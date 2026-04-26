// ============================================================
// src/hooks/useSubscription.ts
// ============================================================
'use client'

import { useState, useEffect } from 'react'
import { createClient } from '@/lib/supabase/client'
import type { UserSubscriptionView } from '@/types/database.types'
import { isSubscriptionActive } from '@/types/database.types'

export function useSubscription() {
  const [subscription, setSubscription] = useState<UserSubscriptionView | null>(null)
  const [loading, setLoading] = useState(true)
  const supabase = createClient()

  useEffect(() => {
    async function fetch() {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) { setLoading(false); return }

      const { data } = await supabase
        .from('user_subscription_view')
        .select('*')
        .eq('user_id', user.id)
        .single()

      setSubscription(data as UserSubscriptionView | null)
      setLoading(false)
    }

    fetch()

    // Real-time updates when subscription changes
    const channel = supabase
      .channel('subscription-changes')
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'subscriptions',
      }, () => fetch())
      .subscribe()

    return () => { supabase.removeChannel(channel) }
  }, [])

  return {
    subscription,
    loading,
    isActive:      subscription ? isSubscriptionActive(subscription.status) : false,
    planName:      subscription?.plan_name ?? null,
    canExportPDF:  subscription?.can_export_pdf ?? false,
    can3DPreview:  subscription?.can_use_3d_preview ?? false,
    canShareLink:  subscription?.can_share_link ?? false,
    exportsLeft:   subscription
      ? subscription.max_exports_per_month === -1
        ? Infinity
        : Math.max(0, subscription.max_exports_per_month - subscription.exports_used_this_month)
      : 0,
  }
}

// ============================================================
// src/components/billing/FeatureGate.tsx
// Wrapper component that shows upgrade prompt for locked features
// ============================================================
'use client'

import { useSubscription } from '@/hooks/useSubscription'
import type { UserSubscriptionView } from '@/types/database.types'

interface FeatureGateProps {
  feature: keyof Pick<UserSubscriptionView, 'can_export_pdf' | 'can_use_3d_preview' | 'can_share_link'>
  requiredPlan?: 'pro' | 'enterprise'
  children: React.ReactNode
  fallback?: React.ReactNode
}

export function FeatureGate({ feature, requiredPlan = 'pro', children, fallback }: FeatureGateProps) {
  const { subscription, loading } = useSubscription()

  if (loading) return null
  if (!subscription) return <UpgradePrompt requiredPlan={requiredPlan} />
  if (!subscription[feature]) return fallback ?? <UpgradePrompt requiredPlan={requiredPlan} />

  return <>{children}</>
}

function UpgradePrompt({ requiredPlan }: { requiredPlan: string }) {
  return (
    <div className="rounded-lg border border-dashed border-primary/40 bg-primary/5 p-6 text-center">
      <div className="text-2xl mb-2">🔒</div>
      <h3 className="font-semibold mb-1 capitalize">{requiredPlan} Feature</h3>
      <p className="text-sm text-muted-foreground mb-4">
        Upgrade your plan to unlock this feature.
      </p>
      <a
        href="/billing"
        className="inline-flex items-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
      >
        View Plans →
      </a>
    </div>
  )
}

// ============================================================
// src/components/billing/PricingTable.tsx
// ============================================================
'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { useSubscription } from '@/hooks/useSubscription'

const PLANS = [
  {
    name: 'starter' as const,
    label: 'Starter',
    monthlyPrice: 49,
    annualPrice: 490,
    description: 'Perfect for independent contractors getting started.',
    features: [
      '3 active projects',
      '5 PDF exports/month',
      'Basic material library',
      'Email support',
    ],
    cta: 'Start free trial',
    highlighted: false,
  },
  {
    name: 'pro' as const,
    label: 'Pro',
    monthlyPrice: 99,
    annualPrice: 990,
    description: 'For growing contracting businesses.',
    features: [
      '25 active projects',
      '50 PDF exports/month',
      'Full material library',
      '3D deck preview',
      'Shareable design links',
      'Priority support',
    ],
    cta: 'Start free trial',
    highlighted: true,
  },
  {
    name: 'enterprise' as const,
    label: 'Enterprise',
    monthlyPrice: 249,
    annualPrice: 2490,
    description: 'For large teams with advanced needs.',
    features: [
      'Unlimited projects',
      'Unlimited exports',
      'Custom material catalog',
      'API access',
      'White-label option',
      'Dedicated support',
      'No location restrictions',
    ],
    cta: 'Contact sales',
    highlighted: false,
  },
]

export function PricingTable() {
  const [interval, setInterval] = useState<'monthly' | 'annual'>('monthly')
  const [loading, setLoading] = useState<string | null>(null)
  const { subscription } = useSubscription()
  const router = useRouter()

  async function handleSubscribe(planName: string) {
    if (planName === 'enterprise') {
      router.push('mailto:sales@yourapp.com')
      return
    }

    setLoading(planName)
    try {
      const res = await fetch('/api/stripe/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planName, interval }),
      })
      const { url, error } = await res.json()
      if (error) throw new Error(error)
      window.location.href = url
    } catch (err) {
      console.error(err)
    } finally {
      setLoading(null)
    }
  }

  async function handleManage() {
    const res = await fetch('/api/stripe/portal', { method: 'POST' })
    const { url } = await res.json()
    window.location.href = url
  }

  return (
    <div className="space-y-8">
      {/* Billing interval toggle */}
      <div className="flex items-center justify-center gap-3">
        <span className={`text-sm ${interval === 'monthly' ? 'font-medium' : 'text-muted-foreground'}`}>Monthly</span>
        <button
          onClick={() => setInterval(i => i === 'monthly' ? 'annual' : 'monthly')}
          className={`w-12 h-6 rounded-full transition-colors ${interval === 'annual' ? 'bg-primary' : 'bg-muted'}`}
        >
          <span className={`block w-4 h-4 rounded-full bg-white mx-1 transition-transform ${interval === 'annual' ? 'translate-x-6' : ''}`} />
        </button>
        <span className={`text-sm ${interval === 'annual' ? 'font-medium' : 'text-muted-foreground'}`}>
          Annual <span className="text-xs text-green-600 font-medium">Save 17%</span>
        </span>
      </div>

      {/* Plan cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {PLANS.map(plan => {
          const price = interval === 'annual' ? plan.annualPrice / 12 : plan.monthlyPrice
          const isCurrent = subscription?.plan_name === plan.name
          const isLoading = loading === plan.name

          return (
            <div
              key={plan.name}
              className={`rounded-xl border p-6 space-y-6 ${
                plan.highlighted
                  ? 'border-primary border-2 relative'
                  : 'border-border'
              }`}
            >
              {plan.highlighted && (
                <div className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-primary px-3 py-0.5 text-xs font-medium text-primary-foreground">
                  Most Popular
                </div>
              )}

              <div>
                <h3 className="font-semibold text-lg">{plan.label}</h3>
                <p className="text-sm text-muted-foreground mt-1">{plan.description}</p>
              </div>

              <div className="flex items-baseline gap-1">
                <span className="text-3xl font-bold">${Math.round(price)}</span>
                <span className="text-muted-foreground text-sm">/mo</span>
              </div>

              <ul className="space-y-2">
                {plan.features.map(f => (
                  <li key={f} className="flex items-start gap-2 text-sm">
                    <span className="text-green-500 mt-0.5">✓</span>
                    {f}
                  </li>
                ))}
              </ul>

              {isCurrent ? (
                <button
                  onClick={handleManage}
                  className="w-full rounded-lg border border-border py-2 text-sm font-medium hover:bg-muted transition-colors"
                >
                  Manage Plan
                </button>
              ) : (
                <button
                  onClick={() => handleSubscribe(plan.name)}
                  disabled={isLoading}
                  className={`w-full rounded-lg py-2 text-sm font-medium transition-colors disabled:opacity-50 ${
                    plan.highlighted
                      ? 'bg-primary text-primary-foreground hover:bg-primary/90'
                      : 'border border-border hover:bg-muted'
                  }`}
                >
                  {isLoading ? 'Redirecting…' : plan.cta}
                </button>
              )}
            </div>
          )
        })}
      </div>

      <p className="text-center text-xs text-muted-foreground">
        All plans include a 14-day free trial. No credit card required to start.
      </p>
    </div>
  )
}
