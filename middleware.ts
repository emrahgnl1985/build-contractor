// ============================================================
// src/middleware.ts
// Handles: session refresh, auth guard, subscription check,
//          and location restriction for protected routes.
// ============================================================
import { createServerClient, type CookieOptions } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

// Routes that require an active session
const PROTECTED_PREFIXES = ['/dashboard', '/designer', '/projects', '/billing', '/api/designs', '/api/stripe/checkout', '/api/stripe/portal']
// Routes that logged-in users shouldn't see
const AUTH_ROUTES = ['/login', '/register']

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl
  let response = NextResponse.next({ request: { headers: request.headers } })

  // ── 1. Refresh session cookie ─────────────────────────────
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        get(name: string) { return request.cookies.get(name)?.value },
        set(name: string, value: string, options: CookieOptions) {
          request.cookies.set({ name, value, ...options })
          response = NextResponse.next({ request: { headers: request.headers } })
          response.cookies.set({ name, value, ...options })
        },
        remove(name: string, options: CookieOptions) {
          request.cookies.set({ name, value: '', ...options })
          response = NextResponse.next({ request: { headers: request.headers } })
          response.cookies.set({ name, value: '', ...options })
        },
      },
    }
  )

  const { data: { session } } = await supabase.auth.getSession()

  // ── 2. Auth guard ─────────────────────────────────────────
  const isProtected = PROTECTED_PREFIXES.some(p => pathname.startsWith(p))
  const isAuthRoute = AUTH_ROUTES.some(p => pathname.startsWith(p))

  if (isProtected && !session) {
    const loginUrl = new URL('/login', request.url)
    loginUrl.searchParams.set('redirectTo', pathname)
    return NextResponse.redirect(loginUrl)
  }

  if (isAuthRoute && session) {
    return NextResponse.redirect(new URL('/dashboard', request.url))
  }

  // ── 3. Subscription check (dashboard routes) ──────────────
  if (session && pathname.startsWith('/dashboard')) {
    const { data: sub } = await supabase
      .from('user_subscription_view')
      .select('status, plan_name')
      .eq('user_id', session.user.id)
      .single()

    // No subscription → redirect to billing/onboarding
    if (!sub && pathname !== '/billing') {
      return NextResponse.redirect(new URL('/billing?setup=true', request.url))
    }

    // Subscription canceled/past-due → prompt to renew (except billing page itself)
    if (sub && ['canceled', 'unpaid', 'past_due'].includes(sub.status) && pathname !== '/billing') {
      return NextResponse.redirect(new URL('/billing?renew=true', request.url))
    }
  }

  // ── 4. Location restriction ───────────────────────────────
  // Platform-level: only allow users from allowed regions to sign up.
  // Per-user: contractors' projects are restricted to their service area.
  // This is handled at the application level (LocationGate component)
  // and DB level (RLS on service_areas). Middleware only does a quick
  // IP-country header check for the platform-level restriction.

  const country = request.headers.get('x-vercel-ip-country') ?? 'US'
  const ALLOWED_COUNTRIES = (process.env.ALLOWED_COUNTRIES ?? 'US').split(',')

  if (pathname.startsWith('/register') && !ALLOWED_COUNTRIES.includes(country)) {
    return NextResponse.redirect(new URL('/not-available', request.url))
  }

  return response
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|not-available|api/stripe/webhooks).*)',
  ],
}
