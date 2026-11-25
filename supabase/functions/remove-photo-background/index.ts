// Background removal for the ID card generator, using the remove.bg API.
//
// POST { image_base64, mime_type }
//   -> { image_base64, mime_type: 'image/png', credits_charged? }
//
// remove.bg returns the same photo (same size, no crop) with a transparent background,
// at full resolution, with hair/edge colour clean-up. The API key never reaches the browser.
//
// Caller must be an active super_admin.
// Setup:  supabase secrets set REMOVE_BG_API_KEY=<key from https://www.remove.bg/dashboard#api-key>
import { createClient } from 'jsr:@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

const REMOVE_BG_URL = 'https://api.remove.bg/v1.0/removebg'
const TIMEOUT_MS = 90_000
const MAX_IMAGE_BASE64 = 16 * 1024 * 1024

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const url = Deno.env.get('SUPABASE_URL') ?? ''
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!url || !serviceKey) return json({ error: 'Server configuration missing' }, 500)

  const authHeader = req.headers.get('Authorization') ?? ''
  const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authHeader } } })
  const { data: userData } = await userClient.auth.getUser()
  const user = userData?.user
  if (!user) return json({ error: 'Please sign in again' }, 401)

  const admin = createClient(url, serviceKey)
  const { data: roles } = await admin
    .from('user_roles')
    .select('role')
    .eq('user_id', user.id)
    .eq('is_active', true)
  if (!(roles ?? []).some((r) => r.role === 'super_admin')) {
    return json({ error: 'Only super admins can generate ID cards' }, 403)
  }

  const apiKey = (Deno.env.get('REMOVE_BG_API_KEY') ?? '').trim()
  if (!apiKey) {
    return json(
      { error: 'remove.bg is not set up. Run: supabase secrets set REMOVE_BG_API_KEY=<your key>' },
      503,
    )
  }

  let body: { image_base64?: string; mime_type?: string }
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Invalid JSON' }, 400)
  }
  const image = String(body.image_base64 ?? '')
  if (!image) return json({ error: 'image_base64 is required' }, 400)
  if (image.length > MAX_IMAGE_BASE64) return json({ error: 'Image is too large' }, 413)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  const call = (size: 'full' | 'preview') =>
    fetch(REMOVE_BG_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        image_file_b64: image,
        size, // 'full' = highest resolution (1 credit); 'preview' = 0.25 MP (free)
        type: 'person', // tuned for people: hair, headwear, clothing edges
        type_level: 'latest',
        format: 'png', // real alpha channel
        channels: 'rgba',
        crop: false, // keep the original framing; we crop to the person ourselves
        semitransparency: true, // soft hair and fabric edges
        shadow_type: 'none',
      }),
    })
  try {
    let res = await call('full')
    let data = await res.json().catch(() => null)
    let preview = false
    if (res.status === 402) {
      // No credits: use a free low-res preview. The client only uses it as a mask on
      // the original full-resolution photo, so the card stays sharp.
      res = await call('preview')
      data = await res.json().catch(() => null)
      preview = true
    }
    if (!res.ok) {
      const err = data?.errors?.[0]
      const detail = err?.title ?? `remove.bg request failed (${res.status})`
      const code = err?.code ? ` [${err.code}]` : ''
      const hint =
        res.status === 402
          ? ' Your remove.bg account is out of credits and free previews.'
          : res.status === 403
            ? ' The remove.bg API key is invalid.'
            : res.status === 429
              ? ' Too many requests, try again in a moment.'
              : ''
      return json({ error: `remove.bg: ${detail}${code}.${hint}` }, res.status === 429 ? 429 : 502)
    }
    const result = data?.data?.result_b64
    if (!result) return json({ error: 'remove.bg returned no image' }, 502)
    return json({
      image_base64: result,
      mime_type: 'image/png',
      preview,
      credits_charged: res.headers.get('X-Credits-Charged') ?? undefined,
    })
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError'
    return json({ error: aborted ? 'remove.bg timed out' : String((e as Error)?.message ?? e) }, 504)
  } finally {
    clearTimeout(timer)
  }
})
