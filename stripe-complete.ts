// ============================================================
// src/lib/stripe/client.ts
// ============================================================
import Stripe from 'stripe'

export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
  apiVersion: '2024-06-20',
  typescript: true,
})

// ============================================================
// src/lib/stripe/plans.ts  –  Plan → Stripe price mapping
// ============================================================
export interface StripePlan {
  name: string
  monthlyPriceId: string
  annualPriceId: string
  productId: string
}

export const STRIPE_PLANS: Record<string, StripePlan> = {
  starter: {
    name: 'Starter',
    monthlyPriceId: process.env.STRIPE_STARTER_MONTHLY_PRICE_ID!,
    annualPriceId:  process.env.STRIPE_STARTER_ANNUAL_PRICE_ID!,
    productId:      process.env.STRIPE_STARTER_PRODUCT_ID!,
  },
  pro: {
    name: 'Pro',
    monthlyPriceId: process.env.STRIPE_PRO_MONTHLY_PRICE_ID!,
    annualPriceId:  process.env.STRIPE_PRO_ANNUAL_PRICE_ID!,
    productId:      process.env.STRIPE_PRO_PRODUCT_ID!,
  },
  enterprise: {
    name: 'Enterprise',
    monthlyPriceId: process.env.STRIPE_ENTERPRISE_MONTHLY_PRICE_ID!,
    annualPriceId:  process.env.STRIPE_ENTERPRISE_ANNUAL_PRICE_ID!,
    productId:      process.env.STRIPE_ENTERPRISE_PRODUCT_ID!,
  },
}

// ============================================================
// src/app/api/stripe/checkout/route.ts  –  Create checkout session
// ============================================================
import { createServerSupabaseClient } from '@/lib/supabase/server'
import { stripe, STRIPE_PLANS } from '@/lib/stripe/client'
import { NextRequest, NextResponse } from 'next/server'

export async function POST(request: NextRequest) {
  const supabase = createServerSupabaseClient()
  const { data: { session } } = await supabase.auth.getSession()

  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { planName, interval } = await request.json() as {
    planName: 'starter' | 'pro' | 'enterprise'
    interval: 'monthly' | 'annual'
  }

  const plan = STRIPE_PLANS[planName]
  if (!plan) return NextResponse.json({ error: 'Invalid plan' }, { status: 400 })

  const priceId = interval === 'annual' ? plan.annualPriceId : plan.monthlyPriceId

  // Get or create Stripe customer
  const { data: existingSub } = await supabase
    .from('subscriptions')
    .select('stripe_customer_id')
    .eq('user_id', session.user.id)
    .single()

  let customerId = existingSub?.stripe_customer_id

  if (!customerId) {
    const customer = await stripe.customers.create({
      email: session.user.email!,
      metadata: { supabase_user_id: session.user.id },
    })
    customerId = customer.id
  }

  const checkoutSession = await stripe.checkout.sessions.create({
    customer: customerId,
    mode: 'subscription',
    payment_method_types: ['card'],
    line_items: [{ price: priceId, quantity: 1 }],
    subscription_data: {
      trial_period_days: 14,
      metadata: {
        supabase_user_id: session.user.id,
        plan_name: planName,
      },
    },
    success_url: `${process.env.NEXT_PUBLIC_APP_URL}/billing?success=true&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url:  `${process.env.NEXT_PUBLIC_APP_URL}/billing?canceled=true`,
    allow_promotion_codes: true,
    billing_address_collection: 'auto',
  })

  return NextResponse.json({ url: checkoutSession.url })
}

// ============================================================
// src/app/api/stripe/portal/route.ts  –  Customer billing portal
// ============================================================
export async function POST_PORTAL(request: NextRequest) {
  const supabase = createServerSupabaseClient()
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { data: sub } = await supabase
    .from('subscriptions')
    .select('stripe_customer_id')
    .eq('user_id', session.user.id)
    .single()

  if (!sub?.stripe_customer_id) {
    return NextResponse.json({ error: 'No subscription found' }, { status: 404 })
  }

  const portalSession = await stripe.billingPortal.sessions.create({
    customer: sub.stripe_customer_id,
    return_url: `${process.env.NEXT_PUBLIC_APP_URL}/billing`,
  })

  return NextResponse.json({ url: portalSession.url })
}

// ============================================================
// src/app/api/stripe/webhooks/route.ts  –  Webhook handler
// ============================================================
import { createAdminSupabaseClient } from '@/lib/supabase/server'
import { headers } from 'next/headers'

const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET!

export async function POST_WEBHOOK(request: NextRequest) {
  const body = await request.text()
  const signature = headers().get('stripe-signature')!

  let event: Stripe.Event
  try {
    event = stripe.webhooks.constructEvent(body, signature, WEBHOOK_SECRET)
  } catch (err) {
    console.error('Webhook signature verification failed:', err)
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 })
  }

  const supabase = createAdminSupabaseClient()

  switch (event.type) {
    case 'checkout.session.completed': {
      const session = event.data.object as Stripe.Checkout.Session
      if (session.mode !== 'subscription') break

      const userId    = session.metadata?.supabase_user_id!
      const planName  = session.metadata?.plan_name!
      const subId     = session.subscription as string

      const stripeSub = await stripe.subscriptions.retrieve(subId)

      // Find plan in DB
      const { data: plan } = await supabase
        .from('plans')
        .select('id')
        .eq('name', planName)
        .single()

      if (!plan) break

      // Upsert subscription record
      await supabase.from('subscriptions').upsert({
        user_id:                 userId,
        plan_id:                 plan.id,
        stripe_customer_id:      session.customer as string,
        stripe_subscription_id:  subId,
        stripe_price_id:         stripeSub.items.data[0].price.id,
        status:                  stripeSub.status,
        billing_interval:        stripeSub.items.data[0].price.recurring?.interval === 'year' ? 'annual' : 'monthly',
        current_period_start:    new Date(stripeSub.current_period_start * 1000).toISOString(),
        current_period_end:      new Date(stripeSub.current_period_end * 1000).toISOString(),
        trial_end:               stripeSub.trial_end ? new Date(stripeSub.trial_end * 1000).toISOString() : null,
      }, { onConflict: 'user_id' })
      break
    }

    case 'customer.subscription.updated': {
      const sub = event.data.object as Stripe.Subscription
      const userId = sub.metadata?.supabase_user_id

      if (!userId) {
        // Look up user by customer id
        const { data: existing } = await supabase
          .from('subscriptions')
          .select('user_id, plan_id')
          .eq('stripe_subscription_id', sub.id)
          .single()
        if (!existing) break
      }

      // Detect plan change
      const newPriceId = sub.items.data[0].price.id
      const { data: plan } = await supabase
        .from('plans')
        .select('id')
        .or(`stripe_monthly_price_id.eq.${newPriceId},stripe_annual_price_id.eq.${newPriceId}`)
        .single()

      await supabase
        .from('subscriptions')
        .update({
          status:                 sub.status,
          stripe_price_id:        newPriceId,
          plan_id:                plan?.id,
          current_period_start:   new Date(sub.current_period_start * 1000).toISOString(),
          current_period_end:     new Date(sub.current_period_end * 1000).toISOString(),
          cancel_at_period_end:   sub.cancel_at_period_end,
          canceled_at:            sub.canceled_at ? new Date(sub.canceled_at * 1000).toISOString() : null,
        })
        .eq('stripe_subscription_id', sub.id)
      break
    }

    case 'customer.subscription.deleted': {
      const sub = event.data.object as Stripe.Subscription
      await supabase
        .from('subscriptions')
        .update({ status: 'canceled', canceled_at: new Date().toISOString() })
        .eq('stripe_subscription_id', sub.id)
      break
    }

    case 'invoice.payment_failed': {
      const invoice = event.data.object as Stripe.Invoice
      await supabase
        .from('subscriptions')
        .update({ status: 'past_due' })
        .eq('stripe_subscription_id', invoice.subscription as string)
      break
    }
  }

  return NextResponse.json({ received: true })
}
