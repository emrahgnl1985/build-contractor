// ============================================================
// src/lib/location/geo.ts
// ============================================================
export interface ZipCodeData {
  zip: string
  city: string
  state: string
  lat: number
  lng: number
}

// Uses the free zippopotam.us API (no key needed) or your own DB
export async function lookupZipCode(zip: string): Promise<ZipCodeData | null> {
  try {
    const res = await fetch(`https://api.zippopotam.us/us/${zip}`, {
      next: { revalidate: 86400 } // Cache 24h
    })
    if (!res.ok) return null

    const data = await res.json()
    return {
      zip,
      city:  data.places[0]['place name'],
      state: data.places[0]['state abbreviation'],
      lat:   parseFloat(data.places[0].latitude),
      lng:   parseFloat(data.places[0].longitude),
    }
  } catch {
    return null
  }
}

// Haversine distance between two coordinates (miles)
export function distanceMiles(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 3958.8  // Earth radius in miles
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLng = (lng2 - lng1) * Math.PI / 180
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

// ============================================================
// src/lib/location/restrictions.ts
// ============================================================
import type { ServiceArea } from '@/types/database.types'
import { lookupZipCode, distanceMiles } from './geo'

export interface LocationCheckResult {
  allowed: boolean
  reason?: string
  matchedArea?: ServiceArea
}

export async function checkZipAllowed(
  zip: string,
  serviceAreas: ServiceArea[]
): Promise<LocationCheckResult> {
  const activeAreas = serviceAreas.filter(a => a.is_active)
  if (activeAreas.length === 0) {
    return { allowed: true }  // No restriction configured → allow all
  }

  for (const area of activeAreas) {
    // Check explicit ZIP list
    if (area.zip_codes.length > 0 && area.zip_codes.includes(zip)) {
      return { allowed: true, matchedArea: area }
    }

    // Check state
    const zipData = await lookupZipCode(zip)
    if (!zipData) continue

    if (area.state_codes.length > 0 && area.state_codes.includes(zipData.state)) {
      return { allowed: true, matchedArea: area }
    }

    // Check radius
    if (area.radius_miles && area.center_lat && area.center_lng) {
      const dist = distanceMiles(zipData.lat, zipData.lng, area.center_lat, area.center_lng)
      if (dist <= area.radius_miles) {
        return { allowed: true, matchedArea: area }
      }
    }
  }

  return {
    allowed: false,
    reason: 'This address is outside your configured service area.',
  }
}

// ============================================================
// src/components/location/LocationGate.tsx
// ============================================================
'use client'

import { useState, useEffect } from 'react'
import { createClient } from '@/lib/supabase/client'
import type { ServiceArea, UserSubscriptionView } from '@/types/database.types'
import { checkZipAllowed } from '@/lib/location/restrictions'

interface LocationGateProps {
  zip: string
  subscription: UserSubscriptionView
  children: React.ReactNode
  fallback?: React.ReactNode
}

export function LocationGate({ zip, subscription, children, fallback }: LocationGateProps) {
  const [allowed, setAllowed] = useState<boolean | null>(null)
  const [reason, setReason] = useState<string>('')
  const supabase = createClient()

  useEffect(() => {
    // Enterprise plan bypasses location restriction
    if (!subscription.location_restriction) {
      setAllowed(true)
      return
    }

    async function check() {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) { setAllowed(false); return }

      const { data: areas } = await supabase
        .from('service_areas')
        .select('*')
        .eq('user_id', user.id)
        .eq('is_active', true)

      const result = await checkZipAllowed(zip, (areas ?? []) as ServiceArea[])
      setAllowed(result.allowed)
      if (!result.allowed) setReason(result.reason ?? '')
    }

    check()
  }, [zip, subscription.location_restriction])

  if (allowed === null) {
    return (
      <div className="flex items-center justify-center h-32 text-muted-foreground">
        <span className="animate-pulse">Checking service area…</span>
      </div>
    )
  }

  if (!allowed) {
    return fallback ?? (
      <div className="rounded-lg border border-yellow-200 bg-yellow-50 p-6 text-center dark:border-yellow-800 dark:bg-yellow-950">
        <div className="text-2xl mb-2">📍</div>
        <h3 className="font-semibold text-yellow-900 dark:text-yellow-100 mb-1">
          Outside your service area
        </h3>
        <p className="text-sm text-yellow-800 dark:text-yellow-200">{reason}</p>
        <p className="text-xs text-yellow-700 dark:text-yellow-300 mt-2">
          Update your service area in <strong>Settings → Service Areas</strong>
        </p>
      </div>
    )
  }

  return <>{children}</>
}

// ============================================================
// src/components/location/ServiceAreaManager.tsx
// Full CRUD component for managing service areas
// ============================================================
'use client'

import { useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import type { ServiceArea } from '@/types/database.types'
import { lookupZipCode } from '@/lib/location/geo'

interface ServiceAreaManagerProps {
  initialAreas: ServiceArea[]
  userId: string
}

export function ServiceAreaManager({ initialAreas, userId }: ServiceAreaManagerProps) {
  const [areas, setAreas]       = useState<ServiceArea[]>(initialAreas)
  const [newZip, setNewZip]     = useState('')
  const [newState, setNewState] = useState('')
  const [label, setLabel]       = useState('')
  const [loading, setLoading]   = useState(false)
  const [error, setError]       = useState('')
  const supabase = createClient()

  async function addZipCode() {
    setError('')
    setLoading(true)

    const zipData = await lookupZipCode(newZip.trim())
    if (!zipData) {
      setError('Invalid ZIP code')
      setLoading(false)
      return
    }

    const { data, error: dbError } = await supabase
      .from('service_areas')
      .insert({
        user_id:    userId,
        label:      label || `${zipData.city}, ${zipData.state}`,
        zip_codes:  [newZip.trim()],
        state_codes: [],
      })
      .select()
      .single()

    if (dbError) { setError(dbError.message); setLoading(false); return }
    if (data) setAreas(prev => [...prev, data as ServiceArea])
    setNewZip('')
    setLabel('')
    setLoading(false)
  }

  async function addState() {
    const { data, error: dbError } = await supabase
      .from('service_areas')
      .insert({
        user_id:    userId,
        label:      `${newState} (entire state)`,
        zip_codes:  [],
        state_codes: [newState.toUpperCase()],
      })
      .select()
      .single()

    if (!dbError && data) setAreas(prev => [...prev, data as ServiceArea])
    setNewState('')
  }

  async function toggleArea(id: string, current: boolean) {
    await supabase.from('service_areas').update({ is_active: !current }).eq('id', id)
    setAreas(prev => prev.map(a => a.id === id ? { ...a, is_active: !current } : a))
  }

  async function deleteArea(id: string) {
    await supabase.from('service_areas').delete().eq('id', id)
    setAreas(prev => prev.filter(a => a.id !== id))
  }

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <h3 className="text-sm font-medium">Current Service Areas</h3>
        {areas.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No restrictions set — you can work anywhere. Add areas to restrict project creation by location.
          </p>
        )}
        {areas.map(area => (
          <div key={area.id} className="flex items-center gap-3 rounded-lg border p-3">
            <button
              onClick={() => toggleArea(area.id, area.is_active)}
              className={`w-10 h-6 rounded-full transition-colors ${area.is_active ? 'bg-green-500' : 'bg-gray-300'}`}
            >
              <span className={`block w-4 h-4 rounded-full bg-white mx-1 transition-transform ${area.is_active ? 'translate-x-4' : ''}`} />
            </button>
            <div className="flex-1">
              <p className="text-sm font-medium">{area.label}</p>
              <p className="text-xs text-muted-foreground">
                {area.zip_codes.length > 0 && `ZIPs: ${area.zip_codes.join(', ')} · `}
                {area.state_codes.length > 0 && `States: ${area.state_codes.join(', ')}`}
              </p>
            </div>
            <button
              onClick={() => deleteArea(area.id)}
              className="text-xs text-red-500 hover:text-red-700"
            >
              Remove
            </button>
          </div>
        ))}
      </div>

      {/* Add ZIP code */}
      <div className="space-y-2">
        <h3 className="text-sm font-medium">Add ZIP Code</h3>
        <div className="flex gap-2">
          <input
            type="text"
            placeholder="60614"
            value={newZip}
            onChange={e => setNewZip(e.target.value)}
            maxLength={5}
            className="flex-1 rounded-md border px-3 py-2 text-sm"
          />
          <input
            type="text"
            placeholder="Label (optional)"
            value={label}
            onChange={e => setLabel(e.target.value)}
            className="flex-1 rounded-md border px-3 py-2 text-sm"
          />
          <button
            onClick={addZipCode}
            disabled={loading || !newZip}
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
          >
            Add
          </button>
        </div>
        {error && <p className="text-xs text-red-500">{error}</p>}
      </div>

      {/* Add State */}
      <div className="space-y-2">
        <h3 className="text-sm font-medium">Add Entire State</h3>
        <div className="flex gap-2">
          <input
            type="text"
            placeholder="IL"
            value={newState}
            onChange={e => setNewState(e.target.value)}
            maxLength={2}
            className="w-20 rounded-md border px-3 py-2 text-sm uppercase"
          />
          <button
            onClick={addState}
            disabled={!newState || newState.length !== 2}
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
          >
            Add State
          </button>
        </div>
      </div>
    </div>
  )
}
