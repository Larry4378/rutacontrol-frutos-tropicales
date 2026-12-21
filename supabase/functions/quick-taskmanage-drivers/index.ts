import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// Función publicada en Supabase con el slug "quick-taskmanage-drivers" (es la que llama la app).
// Basado en la versión publicada (descargada el 2026-12-21), solo reformateada.
// Cambio: la clave del chofer es su DNI de exactamente 8 números.
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type' }
const send = (x: unknown, s = 200) => new Response(JSON.stringify(x), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } })
const isDni = (value: string) => /^\d{8}$/.test(value)

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '')
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const { data: a } = await db.auth.getUser(token)
  if (!a.user) return send({ error: 'Sesión no válida.' }, 401)
  const { data: admin } = await db.from('user_profiles').select('role,is_active').eq('id', a.user.id).maybeSingle()
  if (admin?.role !== 'admin' || !admin.is_active) return send({ error: 'Solo el administrador puede gestionar usuarios.' }, 403)

  const b = await req.json()
  if (b.action === 'create') {
    const name = String(b.fullName || '').trim(), code = String(b.accessCode || '').trim().toUpperCase(), pin = String(b.pin || '')
    if (!name || !/^[A-Z0-9_-]{4,20}$/.test(code) || !isDni(pin)) return send({ error: 'Completa nombre, código y clave (DNI de 8 números).' }, 400)
    const { data: u, error: e } = await db.auth.admin.createUser({ email: code.toLowerCase() + '.' + crypto.randomUUID().slice(0, 8) + '@drivers.rutacontrol.local', password: pin, email_confirm: true, app_metadata: { role: 'driver' } })
    if (e || !u.user) return send({ error: e?.message || 'No se pudo crear.' }, 400)
    const { data: p, error: pe } = await db.from('user_profiles').insert({ id: u.user.id, full_name: name, role: 'driver', access_code: code }).select('id,full_name,role,access_code,is_active,created_at').single()
    return pe ? send({ error: pe.message }, 400) : send({ profile: p })
  }
  if (b.action === 'set-active') {
    const { data: p, error: e } = await db.from('user_profiles').update({ is_active: Boolean(b.isActive) }).eq('id', b.id).select('id,full_name,role,access_code,is_active,created_at').single()
    return e ? send({ error: e.message }, 400) : send({ profile: p })
  }
  if (b.action === 'reset-pin') {
    const pin = String(b.pin || '')
    if (!isDni(pin)) return send({ error: 'La clave (DNI) debe tener exactamente 8 números.' }, 400)
    const { error: e } = await db.auth.admin.updateUserById(b.id, { password: pin })
    return e ? send({ error: e.message }, 400) : send({ ok: true })
  }
  return send({ error: 'Acción no reconocida.' }, 400)
})
