-- ============================================================
-- 001_init.sql  –  Contractor SaaS: core tables + RLS
-- ============================================================

-- Extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "postgis";     -- for geo location queries

-- ─────────────────────────────────────────────────────────────
-- PROFILES  (mirrors auth.users 1-to-1)
-- ─────────────────────────────────────────────────────────────
CREATE TABLE public.profiles (
  id              UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email           TEXT NOT NULL,
  full_name       TEXT,
  company_name    TEXT,
  phone           TEXT,
  avatar_url      TEXT,
  role            TEXT NOT NULL DEFAULT 'contractor' CHECK (role IN ('contractor','admin')),
  onboarded       BOOLEAN NOT NULL DEFAULT FALSE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view own profile"   ON public.profiles FOR SELECT USING (auth.uid() = id);
CREATE POLICY "Users can update own profile" ON public.profiles FOR UPDATE USING (auth.uid() = id);

-- Auto-create profile on signup
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name)
  VALUES (NEW.id, NEW.email, NEW.raw_user_meta_data->>'full_name');
  RETURN NEW;
END;
$$;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- updated_at trigger helper
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
$$;

CREATE TRIGGER set_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ─────────────────────────────────────────────────────────────
-- SUBSCRIPTION PLANS (static reference table)
-- ─────────────────────────────────────────────────────────────
CREATE TABLE public.plans (
  id                    UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name                  TEXT NOT NULL UNIQUE,           -- 'starter' | 'pro' | 'enterprise'
  stripe_product_id     TEXT UNIQUE,
  stripe_monthly_price_id TEXT,
  stripe_annual_price_id  TEXT,
  monthly_price_cents   INT NOT NULL DEFAULT 0,
  annual_price_cents    INT NOT NULL DEFAULT 0,
  max_projects          INT NOT NULL DEFAULT 3,         -- -1 = unlimited
  max_exports_per_month INT NOT NULL DEFAULT 5,
  can_export_pdf        BOOLEAN NOT NULL DEFAULT FALSE,
  can_use_3d_preview    BOOLEAN NOT NULL DEFAULT FALSE,
  can_share_link        BOOLEAN NOT NULL DEFAULT FALSE,
  location_restriction  BOOLEAN NOT NULL DEFAULT TRUE,  -- locked to service area
  features              JSONB NOT NULL DEFAULT '[]',
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed default plans
INSERT INTO public.plans (name, monthly_price_cents, annual_price_cents,
  max_projects, max_exports_per_month, can_export_pdf, can_use_3d_preview,
  can_share_link, location_restriction, features)
VALUES
  ('starter',    4900, 49000,  3,  5,  FALSE, FALSE, FALSE, TRUE,
   '["5 project slots","5 PDF exports/mo","Basic materials","Email support"]'),
  ('pro',       9900, 99000,  25, 50, TRUE,  TRUE,  TRUE,  TRUE,
   '["25 project slots","50 PDF exports/mo","All materials","3D preview","Share links","Priority support"]'),
  ('enterprise',24900,249000, -1, -1, TRUE,  TRUE,  TRUE,  FALSE,
   '["Unlimited projects","Unlimited exports","Custom materials","API access","White-label","Dedicated support"]');

-- ─────────────────────────────────────────────────────────────
-- SUBSCRIPTIONS
-- ─────────────────────────────────────────────────────────────
CREATE TABLE public.subscriptions (
  id                       UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id                  UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  plan_id                  UUID NOT NULL REFERENCES public.plans(id),
  stripe_customer_id       TEXT UNIQUE,
  stripe_subscription_id   TEXT UNIQUE,
  stripe_price_id          TEXT,
  status                   TEXT NOT NULL DEFAULT 'trialing'
                           CHECK (status IN ('trialing','active','past_due','canceled','unpaid','incomplete','incomplete_expired','paused')),
  billing_interval         TEXT NOT NULL DEFAULT 'monthly' CHECK (billing_interval IN ('monthly','annual')),
  current_period_start     TIMESTAMPTZ,
  current_period_end       TIMESTAMPTZ,
  trial_end                TIMESTAMPTZ,
  cancel_at_period_end     BOOLEAN NOT NULL DEFAULT FALSE,
  canceled_at              TIMESTAMPTZ,
  exports_used_this_month  INT NOT NULL DEFAULT 0,
  exports_reset_at         TIMESTAMPTZ NOT NULL DEFAULT (date_trunc('month', NOW()) + INTERVAL '1 month'),
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view own subscription" ON public.subscriptions FOR SELECT USING (auth.uid() = user_id);
-- Only service role can insert/update (via webhooks)

CREATE TRIGGER set_subscriptions_updated_at
  BEFORE UPDATE ON public.subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ─────────────────────────────────────────────────────────────
-- SERVICE AREAS (location restrictions per user/subscription)
-- ─────────────────────────────────────────────────────────────
CREATE TABLE public.service_areas (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id     UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  label       TEXT NOT NULL,                        -- e.g. "Chicago Metro"
  zip_codes   TEXT[] NOT NULL DEFAULT '{}',         -- array of allowed ZIPs
  state_codes TEXT[] NOT NULL DEFAULT '{}',         -- e.g. ['IL','WI']
  radius_miles INT,                                 -- optional radius from center
  center_lat  DECIMAL(9,6),
  center_lng  DECIMAL(9,6),
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.service_areas ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can manage own service areas" ON public.service_areas FOR ALL USING (auth.uid() = user_id);

-- Admin-controlled global allowed regions (optional platform lock)
CREATE TABLE public.allowed_regions (
  id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name         TEXT NOT NULL,
  country_code TEXT NOT NULL DEFAULT 'US',
  state_codes  TEXT[] NOT NULL DEFAULT '{}',
  zip_codes    TEXT[] NOT NULL DEFAULT '{}',
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─────────────────────────────────────────────────────────────
-- PROJECTS
-- ─────────────────────────────────────────────────────────────
CREATE TABLE public.projects (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id       UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  description   TEXT,
  client_name   TEXT,
  client_email  TEXT,
  client_phone  TEXT,
  address       TEXT,
  zip_code      TEXT,
  city          TEXT,
  state         TEXT,
  status        TEXT NOT NULL DEFAULT 'draft'
                CHECK (status IN ('draft','active','quoted','won','lost','archived')),
  thumbnail_url TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can manage own projects" ON public.projects FOR ALL USING (auth.uid() = user_id);

CREATE TRIGGER set_projects_updated_at
  BEFORE UPDATE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ─────────────────────────────────────────────────────────────
-- DESIGNS (the deck design canvas state)
-- ─────────────────────────────────────────────────────────────
CREATE TABLE public.designs (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id      UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  name            TEXT NOT NULL DEFAULT 'Untitled Design',
  canvas_data     JSONB NOT NULL DEFAULT '{}',      -- Konva stage JSON
  dimensions      JSONB NOT NULL DEFAULT '{"width":20,"height":12,"unit":"ft"}',
  materials       JSONB NOT NULL DEFAULT '[]',
  cost_estimate   DECIMAL(10,2),
  share_token     TEXT UNIQUE DEFAULT encode(gen_random_bytes(16), 'hex'),
  is_public       BOOLEAN NOT NULL DEFAULT FALSE,
  version         INT NOT NULL DEFAULT 1,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.designs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can manage own designs"    ON public.designs FOR ALL USING (auth.uid() = user_id);
CREATE POLICY "Public designs viewable by all"  ON public.designs FOR SELECT USING (is_public = TRUE);

CREATE TRIGGER set_designs_updated_at
  BEFORE UPDATE ON public.designs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ─────────────────────────────────────────────────────────────
-- DESIGN EXPORTS (track usage for billing limits)
-- ─────────────────────────────────────────────────────────────
CREATE TABLE public.design_exports (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  design_id   UUID NOT NULL REFERENCES public.designs(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  format      TEXT NOT NULL CHECK (format IN ('pdf','png','csv')),
  file_url    TEXT,
  file_size   INT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.design_exports ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view own exports" ON public.design_exports FOR SELECT USING (auth.uid() = user_id);

-- Function to increment export count on subscription
CREATE OR REPLACE FUNCTION public.increment_export_count()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  UPDATE public.subscriptions
  SET exports_used_this_month = exports_used_this_month + 1
  WHERE user_id = NEW.user_id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER after_design_export
  AFTER INSERT ON public.design_exports
  FOR EACH ROW EXECUTE FUNCTION public.increment_export_count();

-- ─────────────────────────────────────────────────────────────
-- MATERIALS CATALOG (deck building materials)
-- ─────────────────────────────────────────────────────────────
CREATE TABLE public.materials (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name            TEXT NOT NULL,
  category        TEXT NOT NULL CHECK (category IN ('decking','framing','fasteners','railing','stairs','finishing','composite','wood','pvc')),
  brand           TEXT,
  sku             TEXT,
  color           TEXT,
  texture_url     TEXT,
  thumbnail_url   TEXT,
  price_per_sqft  DECIMAL(8,2),
  price_per_unit  DECIMAL(8,2),
  unit            TEXT DEFAULT 'sqft',
  plan_required   TEXT NOT NULL DEFAULT 'starter' CHECK (plan_required IN ('starter','pro','enterprise')),
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  metadata        JSONB NOT NULL DEFAULT '{}',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Public read, admin-only write
ALTER TABLE public.materials ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Materials are publicly readable" ON public.materials FOR SELECT TO authenticated USING (is_active = TRUE);

-- ─────────────────────────────────────────────────────────────
-- QUOTES
-- ─────────────────────────────────────────────────────────────
CREATE TABLE public.quotes (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id      UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  design_id       UUID REFERENCES public.designs(id),
  user_id         UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  quote_number    TEXT NOT NULL,
  line_items      JSONB NOT NULL DEFAULT '[]',
  subtotal_cents  INT NOT NULL DEFAULT 0,
  tax_rate        DECIMAL(5,4) NOT NULL DEFAULT 0.0,
  tax_cents       INT NOT NULL DEFAULT 0,
  total_cents     INT NOT NULL DEFAULT 0,
  notes           TEXT,
  valid_until     DATE,
  status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','accepted','declined','expired')),
  pdf_url         TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.quotes ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can manage own quotes" ON public.quotes FOR ALL USING (auth.uid() = user_id);

CREATE TRIGGER set_quotes_updated_at
  BEFORE UPDATE ON public.quotes
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ─────────────────────────────────────────────────────────────
-- HELPFUL VIEWS
-- ─────────────────────────────────────────────────────────────

-- User's subscription with plan details (used on every page load)
CREATE OR REPLACE VIEW public.user_subscription_view AS
SELECT
  s.user_id,
  s.status,
  s.stripe_customer_id,
  s.stripe_subscription_id,
  s.current_period_end,
  s.trial_end,
  s.cancel_at_period_end,
  s.billing_interval,
  s.exports_used_this_month,
  s.exports_reset_at,
  p.name                    AS plan_name,
  p.max_projects,
  p.max_exports_per_month,
  p.can_export_pdf,
  p.can_use_3d_preview,
  p.can_share_link,
  p.location_restriction,
  p.features
FROM public.subscriptions s
JOIN public.plans p ON s.plan_id = p.id;

-- Project counts per user (for limit enforcement)
CREATE OR REPLACE VIEW public.user_project_counts AS
SELECT user_id, COUNT(*) AS total_projects
FROM public.projects
WHERE status != 'archived'
GROUP BY user_id;
