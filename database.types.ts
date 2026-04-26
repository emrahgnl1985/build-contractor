// ============================================================
// src/types/database.types.ts
// Run: npx supabase gen types typescript --linked > src/types/database.types.ts
// This file is a manually-maintained version for bootstrapping
// ============================================================

export type PlanName = 'starter' | 'pro' | 'enterprise'
export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'canceled' | 'unpaid' | 'incomplete' | 'incomplete_expired' | 'paused'
export type ProjectStatus = 'draft' | 'active' | 'quoted' | 'won' | 'lost' | 'archived'
export type QuoteStatus = 'draft' | 'sent' | 'accepted' | 'declined' | 'expired'
export type ExportFormat = 'pdf' | 'png' | 'csv'
export type MaterialCategory = 'decking' | 'framing' | 'fasteners' | 'railing' | 'stairs' | 'finishing' | 'composite' | 'wood' | 'pvc'
export type UserRole = 'contractor' | 'admin'

// ─── Database Row Types ───────────────────────────────────────

export interface Profile {
  id: string
  email: string
  full_name: string | null
  company_name: string | null
  phone: string | null
  avatar_url: string | null
  role: UserRole
  onboarded: boolean
  created_at: string
  updated_at: string
}

export interface Plan {
  id: string
  name: PlanName
  stripe_product_id: string | null
  stripe_monthly_price_id: string | null
  stripe_annual_price_id: string | null
  monthly_price_cents: number
  annual_price_cents: number
  max_projects: number           // -1 = unlimited
  max_exports_per_month: number  // -1 = unlimited
  can_export_pdf: boolean
  can_use_3d_preview: boolean
  can_share_link: boolean
  location_restriction: boolean
  features: string[]
  created_at: string
}

export interface Subscription {
  id: string
  user_id: string
  plan_id: string
  stripe_customer_id: string | null
  stripe_subscription_id: string | null
  stripe_price_id: string | null
  status: SubscriptionStatus
  billing_interval: 'monthly' | 'annual'
  current_period_start: string | null
  current_period_end: string | null
  trial_end: string | null
  cancel_at_period_end: boolean
  canceled_at: string | null
  exports_used_this_month: number
  exports_reset_at: string
  created_at: string
  updated_at: string
}

export interface UserSubscriptionView {
  user_id: string
  status: SubscriptionStatus
  stripe_customer_id: string | null
  stripe_subscription_id: string | null
  current_period_end: string | null
  trial_end: string | null
  cancel_at_period_end: boolean
  billing_interval: 'monthly' | 'annual'
  exports_used_this_month: number
  exports_reset_at: string
  plan_name: PlanName
  max_projects: number
  max_exports_per_month: number
  can_export_pdf: boolean
  can_use_3d_preview: boolean
  can_share_link: boolean
  location_restriction: boolean
  features: string[]
}

export interface Project {
  id: string
  user_id: string
  name: string
  description: string | null
  client_name: string | null
  client_email: string | null
  client_phone: string | null
  address: string | null
  zip_code: string | null
  city: string | null
  state: string | null
  status: ProjectStatus
  thumbnail_url: string | null
  created_at: string
  updated_at: string
}

export interface DesignDimensions {
  width: number
  height: number
  unit: 'ft' | 'm'
}

export interface DesignMaterial {
  materialId: string
  name: string
  area: number
  unit: string
  pricePerUnit: number
  total: number
}

export interface Design {
  id: string
  project_id: string
  user_id: string
  name: string
  canvas_data: Record<string, unknown>  // Konva stage JSON
  dimensions: DesignDimensions
  materials: DesignMaterial[]
  cost_estimate: number | null
  share_token: string
  is_public: boolean
  version: number
  created_at: string
  updated_at: string
}

export interface Material {
  id: string
  name: string
  category: MaterialCategory
  brand: string | null
  sku: string | null
  color: string | null
  texture_url: string | null
  thumbnail_url: string | null
  price_per_sqft: number | null
  price_per_unit: number | null
  unit: string
  plan_required: PlanName
  is_active: boolean
  metadata: Record<string, unknown>
  created_at: string
}

export interface QuoteLineItem {
  description: string
  quantity: number
  unit: string
  unit_price_cents: number
  total_cents: number
  material_id?: string
}

export interface Quote {
  id: string
  project_id: string
  design_id: string | null
  user_id: string
  quote_number: string
  line_items: QuoteLineItem[]
  subtotal_cents: number
  tax_rate: number
  tax_cents: number
  total_cents: number
  notes: string | null
  valid_until: string | null
  status: QuoteStatus
  pdf_url: string | null
  created_at: string
  updated_at: string
}

export interface ServiceArea {
  id: string
  user_id: string
  label: string
  zip_codes: string[]
  state_codes: string[]
  radius_miles: number | null
  center_lat: number | null
  center_lng: number | null
  is_active: boolean
  created_at: string
}

// ─── Feature Gate Helper ──────────────────────────────────────

export function isSubscriptionActive(status: SubscriptionStatus): boolean {
  return ['active', 'trialing'].includes(status)
}

export function canExport(sub: UserSubscriptionView): boolean {
  if (!isSubscriptionActive(sub.status)) return false
  if (!sub.can_export_pdf) return false
  if (sub.max_exports_per_month === -1) return true
  return sub.exports_used_this_month < sub.max_exports_per_month
}

export function canCreateProject(sub: UserSubscriptionView, currentCount: number): boolean {
  if (!isSubscriptionActive(sub.status)) return false
  if (sub.max_projects === -1) return true
  return currentCount < sub.max_projects
}

export function hasFeature(sub: UserSubscriptionView, feature: keyof Pick<UserSubscriptionView,
  'can_export_pdf' | 'can_use_3d_preview' | 'can_share_link'>): boolean {
  return isSubscriptionActive(sub.status) && sub[feature]
}
