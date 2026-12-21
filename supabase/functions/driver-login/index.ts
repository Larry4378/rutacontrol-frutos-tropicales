import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// Basado en la versión publicada en Supabase (descargada el 2026-12-21).
// Cambio: la clave del chofer es su DNI de 8 números; se siguen aceptando las claves antiguas de 6.
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const { accessCode, pin } = await req.json()
  const accessCodeNormalized = String(accessCode || '').trim().toUpperCase()
  if (!accessCodeNormalized || !/^(\d{8}|\d{6})$/.test(String(pin || ''))) return reply({ error: 'Ingresa tu código y tu clave (DNI de 8 números).' }, 400)

  const url = Deno.env.get('SUPABASE_URL')!
  const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const { data: profile } = await service.from('user_profiles').select('id,is_active').eq('access_code', accessCodeNormalized).eq('role', 'driver').maybeSingle()
  if (!profile || !profile.is_active) return reply({ error: 'Este acceso no está activo.' }, 401)

  const { data: authUser, error: authError } = await service.auth.admin.getUserById(profile.id)
  if (authError || !authUser.user?.email) return reply({ error: 'No se pudo encontrar la cuenta.' }, 401)

  const login = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!)
  const { data, error } = await login.auth.signInWithPassword({ email: authUser.user.email, password: String(pin) })
  return error ? reply({ error: 'Clave incorrecta.' }, 401) : reply({ session: data.session })
})
