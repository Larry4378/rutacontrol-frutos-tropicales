-- Esquema real de la base de datos de Supabase (proyecto idwyvmhfyfsklykxmcdm).
-- Generado el 2026-12-21 con consultas de solo lectura (supabase db query --read-only), sin Docker.
-- Es una REFERENCIA del estado actual, no una migración: no ejecutar tal cual sobre la base existente.
-- Para regenerarlo con pg_dump completo: npx supabase db dump --remote --schema public,private -f supabase/schema.sql (requiere Docker).

-- ======================================================================
-- TABLAS
-- ======================================================================

create table public.driver_vehicle_assignments (
  driver_id uuid not null,
  vehicle_id uuid not null,
  constraint driver_vehicle_assignments_pkey PRIMARY KEY (driver_id, vehicle_id),
  constraint driver_vehicle_assignments_driver_id_fkey FOREIGN KEY (driver_id) REFERENCES profiles(id) ON DELETE CASCADE,
  constraint driver_vehicle_assignments_vehicle_id_fkey FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE CASCADE
);
alter table public.driver_vehicle_assignments enable row level security;

create table public.evidence (
  id uuid not null default gen_random_uuid(),
  trip_id uuid,
  vehicle_id uuid not null,
  created_by uuid not null,
  storage_path text not null,
  media_type text not null,
  stage text not null,
  created_at timestamp with time zone not null default now(),
  constraint evidence_pkey PRIMARY KEY (id),
  constraint evidence_created_by_fkey FOREIGN KEY (created_by) REFERENCES profiles(id),
  constraint evidence_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE,
  constraint evidence_vehicle_id_fkey FOREIGN KEY (vehicle_id) REFERENCES vehicles(id),
  constraint evidence_media_type_check CHECK ((media_type = ANY (ARRAY['image'::text, 'video'::text, 'receipt'::text]))),
  constraint evidence_stage_check CHECK ((stage = ANY (ARRAY['departure'::text, 'return'::text, 'maintenance'::text, 'fuel'::text])))
);
alter table public.evidence enable row level security;

create table public.fuel_records (
  id uuid not null default gen_random_uuid(),
  vehicle_id uuid not null,
  created_by uuid not null,
  provider text,
  amount numeric,
  odometer_km numeric,
  registered_at timestamp with time zone not null default now(),
  created_at timestamp with time zone not null default now(),
  fuel_product text,
  gallons numeric,
  review_status text not null default 'Pendiente de revisión'::text,
  receipt_path text,
  receipt_details jsonb not null default '[]'::jsonb,
  constraint fuel_records_pkey PRIMARY KEY (id),
  constraint fuel_records_created_by_fkey FOREIGN KEY (created_by) REFERENCES profiles(id),
  constraint fuel_records_vehicle_id_fkey FOREIGN KEY (vehicle_id) REFERENCES vehicles(id),
  constraint fuel_records_amount_check CHECK ((amount >= (0)::numeric)),
  constraint fuel_records_gallons_check CHECK (((gallons IS NULL) OR (gallons >= (0)::numeric))),
  constraint fuel_records_odometer_km_check CHECK ((odometer_km >= (0)::numeric)),
  constraint fuel_records_review_status_check CHECK ((review_status = ANY (ARRAY['Pendiente de revisión'::text, 'Datos detectados'::text, 'Revisado'::text])))
);
alter table public.fuel_records enable row level security;

create table public.maintenance_records (
  id uuid not null default gen_random_uuid(),
  vehicle_id uuid not null,
  created_by uuid not null,
  service_type text not null default 'Afinamiento general'::text,
  service_date date not null default CURRENT_DATE,
  service_km numeric not null,
  next_date date,
  next_km numeric,
  notes text,
  created_at timestamp with time zone not null default now(),
  constraint maintenance_records_pkey PRIMARY KEY (id),
  constraint maintenance_records_created_by_fkey FOREIGN KEY (created_by) REFERENCES profiles(id),
  constraint maintenance_records_vehicle_id_fkey FOREIGN KEY (vehicle_id) REFERENCES vehicles(id),
  constraint maintenance_records_service_km_check CHECK ((service_km >= (0)::numeric))
);
alter table public.maintenance_records enable row level security;

create table public.profiles (
  id uuid not null,
  email text not null,
  full_name text,
  role text not null default 'driver'::text,
  created_at timestamp with time zone not null default now(),
  constraint profiles_email_key UNIQUE (email),
  constraint profiles_pkey PRIMARY KEY (id),
  constraint profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint profiles_role_check CHECK ((role = ANY (ARRAY['admin'::text, 'driver'::text])))
);
alter table public.profiles enable row level security;

create table public.trip_live_locations (
  trip_id uuid not null,
  latitude double precision not null,
  longitude double precision not null,
  accuracy double precision not null,
  speed double precision,
  heading double precision,
  captured_at timestamp with time zone not null,
  updated_at timestamp with time zone not null default now(),
  constraint trip_live_locations_pkey PRIMARY KEY (trip_id),
  constraint trip_live_locations_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE,
  constraint trip_live_locations_accuracy_check CHECK ((accuracy >= (0)::double precision)),
  constraint trip_live_locations_heading_check CHECK (((heading IS NULL) OR ((heading >= (0)::double precision) AND (heading <= (360)::double precision)))),
  constraint trip_live_locations_latitude_check CHECK (((latitude >= ('-90'::integer)::double precision) AND (latitude <= (90)::double precision))),
  constraint trip_live_locations_longitude_check CHECK (((longitude >= ('-180'::integer)::double precision) AND (longitude <= (180)::double precision))),
  constraint trip_live_locations_speed_check CHECK (((speed IS NULL) OR (speed >= (0)::double precision)))
);
alter table public.trip_live_locations enable row level security;

create table public.trips (
  id uuid not null default gen_random_uuid(),
  vehicle_id uuid not null,
  driver_id uuid not null,
  departure_at timestamp with time zone not null default now(),
  return_at timestamp with time zone,
  origin text not null,
  destination text,
  start_km numeric not null,
  end_km numeric,
  status text not null default 'En ruta'::text,
  route_points jsonb not null default '[]'::jsonb,
  notes text,
  created_at timestamp with time zone not null default now(),
  driver_profile_id uuid,
  constraint trips_pkey PRIMARY KEY (id),
  constraint trips_driver_id_fkey FOREIGN KEY (driver_id) REFERENCES profiles(id),
  constraint trips_driver_profile_id_fkey FOREIGN KEY (driver_profile_id) REFERENCES user_profiles(id),
  constraint trips_vehicle_id_fkey FOREIGN KEY (vehicle_id) REFERENCES vehicles(id),
  constraint trips_check CHECK ((end_km >= start_km)),
  constraint trips_start_km_check CHECK ((start_km >= (0)::numeric))
);
alter table public.trips enable row level security;

create table public.user_profiles (
  id uuid not null,
  full_name text not null,
  role text not null default 'driver'::text,
  access_code text,
  is_active boolean not null default true,
  qr_token uuid not null default gen_random_uuid(),
  created_at timestamp with time zone not null default now(),
  permissions jsonb not null default '{"fuel": false, "trips": true, "arrival": true, "departure": true, "maintenance": false}'::jsonb,
  constraint user_profiles_access_code_key UNIQUE (access_code),
  constraint user_profiles_qr_token_key UNIQUE (qr_token),
  constraint user_profiles_pkey PRIMARY KEY (id),
  constraint user_profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint user_profiles_role_check CHECK ((role = ANY (ARRAY['admin'::text, 'driver'::text])))
);
alter table public.user_profiles enable row level security;

create table public.vehicles (
  id uuid not null default gen_random_uuid(),
  plate text not null,
  brand text not null,
  model text not null,
  year integer,
  current_km numeric not null default 0,
  status text not null default 'Disponible'::text,
  created_at timestamp with time zone not null default now(),
  ownership text not null,
  vehicle_type text not null default 'Camioneta'::text,
  constraint vehicles_plate_key UNIQUE (plate),
  constraint vehicles_pkey PRIMARY KEY (id),
  constraint vehicles_current_km_check CHECK ((current_km >= (0)::numeric))
);
alter table public.vehicles enable row level security;

-- ======================================================================
-- ÍNDICES
-- ======================================================================

CREATE INDEX fuel_records_created_by_registered_at_idx ON public.fuel_records USING btree (created_by, registered_at DESC);

-- ======================================================================
-- FUNCIONES
-- ======================================================================

CREATE OR REPLACE FUNCTION private.can_manage_assigned_maintenance(target_vehicle_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
  select exists (
    select 1
    from public.user_profiles profile
    where profile.id = auth.uid()
      and profile.role = 'driver'
      and profile.is_active
      and coalesce((profile.permissions ->> 'maintenance')::boolean, false)
      and (
        profile.permissions ->> 'assignedVehicleId' = target_vehicle_id::text
        or (
          jsonb_typeof(profile.permissions -> 'allowedVehicleIds') = 'array'
          and exists (
            select 1
            from jsonb_array_elements_text(profile.permissions -> 'allowedVehicleIds') as permitted_vehicle(id)
            where permitted_vehicle.id = target_vehicle_id::text
          )
        )
      )
  );
$function$
;

CREATE OR REPLACE FUNCTION private.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'private', 'public'
AS $function$
begin
  insert into public.profiles (id, email, full_name, role)
  values (
    new.id,
    lower(new.email),
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    case when lower(new.email) = 'larryesteves11@gmail.com' then 'admin' else 'driver' end
  );
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION private.is_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'private', 'public'
AS $function$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
$function$
;

CREATE OR REPLACE FUNCTION private.is_rutacontrol_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
  select exists (
    select 1 from public.user_profiles
    where id = auth.uid() and role = 'admin' and is_active
  );
$function$
;

CREATE OR REPLACE FUNCTION private.list_active_trip_drivers()
 RETURNS TABLE(id uuid, full_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select driver.id, driver.full_name
  from public.user_profiles driver
  where driver.role = 'driver'
    and driver.is_active
    and exists (
      select 1
      from public.user_profiles requester
      where requester.id = (select auth.uid())
        and requester.is_active
    )
  order by driver.full_name;
$function$
;

CREATE OR REPLACE FUNCTION public.list_active_trip_drivers()
 RETURNS TABLE(id uuid, full_name text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select directory.id, directory.full_name
  from private.list_active_trip_drivers() directory;
$function$
;

CREATE OR REPLACE FUNCTION public.rls_auto_enable()
 RETURNS event_trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  cmd record;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$function$
;

-- ======================================================================
-- POLÍTICAS RLS (public, private y storage)
-- ======================================================================

create policy "admins manage assignments" on public.driver_vehicle_assignments as PERMISSIVE for ALL to authenticated
  using (( SELECT private.is_admin() AS is_admin))
  with check (( SELECT private.is_admin() AS is_admin));

create policy "evidence own insert" on public.evidence as PERMISSIVE for INSERT to authenticated
  with check ((created_by = ( SELECT auth.uid() AS uid)));

create policy "evidence own or admin read" on public.evidence as PERMISSIVE for SELECT to authenticated
  using (((created_by = ( SELECT auth.uid() AS uid)) OR ( SELECT private.is_admin() AS is_admin)));

create policy "fuel admin delete" on public.fuel_records as PERMISSIVE for DELETE to authenticated
  using (( SELECT private.is_admin() AS is_admin));

create policy "fuel admin update" on public.fuel_records as PERMISSIVE for UPDATE to authenticated
  using (( SELECT private.is_admin() AS is_admin))
  with check (( SELECT private.is_admin() AS is_admin));

create policy "fuel driver or admin insert" on public.fuel_records as PERMISSIVE for INSERT to authenticated
  with check (((created_by = auth.uid()) AND (EXISTS ( SELECT 1
   FROM user_profiles profile
  WHERE ((profile.id = auth.uid()) AND (profile.is_active = true) AND ((profile.role = 'admin'::text) OR COALESCE(((profile.permissions ->> 'fuel'::text))::boolean, false)))))));

create policy "fuel own or admin read" on public.fuel_records as PERMISSIVE for SELECT to authenticated
  using (((created_by = ( SELECT auth.uid() AS uid)) OR ( SELECT private.is_admin() AS is_admin)));

create policy "maintenance delete authorized" on public.maintenance_records as PERMISSIVE for DELETE to authenticated
  using ((( SELECT private.is_rutacontrol_admin() AS is_rutacontrol_admin) OR ((created_by = ( SELECT auth.uid() AS uid)) AND ( SELECT private.can_manage_assigned_maintenance(maintenance_records.vehicle_id) AS can_manage_assigned_maintenance))));

create policy "maintenance insert authorized" on public.maintenance_records as PERMISSIVE for INSERT to authenticated
  with check (((created_by = ( SELECT auth.uid() AS uid)) AND (( SELECT private.is_rutacontrol_admin() AS is_rutacontrol_admin) OR ( SELECT private.can_manage_assigned_maintenance(maintenance_records.vehicle_id) AS can_manage_assigned_maintenance))));

create policy "maintenance read authorized" on public.maintenance_records as PERMISSIVE for SELECT to authenticated
  using ((( SELECT private.is_rutacontrol_admin() AS is_rutacontrol_admin) OR ((created_by = ( SELECT auth.uid() AS uid)) AND ( SELECT private.can_manage_assigned_maintenance(maintenance_records.vehicle_id) AS can_manage_assigned_maintenance))));

create policy "maintenance update authorized" on public.maintenance_records as PERMISSIVE for UPDATE to authenticated
  using ((( SELECT private.is_rutacontrol_admin() AS is_rutacontrol_admin) OR ((created_by = ( SELECT auth.uid() AS uid)) AND ( SELECT private.can_manage_assigned_maintenance(maintenance_records.vehicle_id) AS can_manage_assigned_maintenance))))
  with check ((( SELECT private.is_rutacontrol_admin() AS is_rutacontrol_admin) OR ((created_by = ( SELECT auth.uid() AS uid)) AND ( SELECT private.can_manage_assigned_maintenance(maintenance_records.vehicle_id) AS can_manage_assigned_maintenance))));

create policy "profile self or admin read" on public.profiles as PERMISSIVE for SELECT to authenticated
  using (((id = ( SELECT auth.uid() AS uid)) OR ( SELECT private.is_admin() AS is_admin)));

create policy "drivers create own live location" on public.trip_live_locations as PERMISSIVE for INSERT to authenticated
  with check ((EXISTS ( SELECT 1
   FROM (trips trip
     JOIN user_profiles profile ON ((profile.id = ( SELECT auth.uid() AS uid))))
  WHERE ((trip.id = trip_live_locations.trip_id) AND (trip.driver_id = ( SELECT auth.uid() AS uid)) AND (trip.end_km IS NULL) AND (trip.status <> 'Finalizado'::text) AND profile.is_active))));

create policy "drivers update own live location" on public.trip_live_locations as PERMISSIVE for UPDATE to authenticated
  using ((EXISTS ( SELECT 1
   FROM trips trip
  WHERE ((trip.id = trip_live_locations.trip_id) AND (trip.driver_id = ( SELECT auth.uid() AS uid)) AND (trip.end_km IS NULL) AND (trip.status <> 'Finalizado'::text)))))
  with check ((EXISTS ( SELECT 1
   FROM (trips trip
     JOIN user_profiles profile ON ((profile.id = ( SELECT auth.uid() AS uid))))
  WHERE ((trip.id = trip_live_locations.trip_id) AND (trip.driver_id = ( SELECT auth.uid() AS uid)) AND (trip.end_km IS NULL) AND (trip.status <> 'Finalizado'::text) AND profile.is_active))));

create policy "live locations own trip or admin read" on public.trip_live_locations as PERMISSIVE for SELECT to authenticated
  using ((EXISTS ( SELECT 1
   FROM trips trip
  WHERE ((trip.id = trip_live_locations.trip_id) AND ((trip.driver_id = ( SELECT auth.uid() AS uid)) OR ( SELECT private.is_rutacontrol_admin() AS is_rutacontrol_admin))))));

create policy "trips own or admin read" on public.trips as PERMISSIVE for SELECT to authenticated
  using (((driver_id = ( SELECT auth.uid() AS uid)) OR ( SELECT private.is_admin() AS is_admin)));

create policy "trips own or admin update" on public.trips as PERMISSIVE for UPDATE to authenticated
  using (((driver_id = ( SELECT auth.uid() AS uid)) OR ( SELECT private.is_admin() AS is_admin)))
  with check (((driver_id = ( SELECT auth.uid() AS uid)) OR ( SELECT private.is_admin() AS is_admin)));

create policy "users create departure trips" on public.trips as PERMISSIVE for INSERT to authenticated
  with check (((driver_id = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM user_profiles selected_driver
  WHERE ((selected_driver.id = trips.driver_profile_id) AND (selected_driver.role = 'driver'::text) AND selected_driver.is_active))) AND (EXISTS ( SELECT 1
   FROM user_profiles requester
  WHERE ((requester.id = ( SELECT auth.uid() AS uid)) AND requester.is_active AND ((requester.role = 'admin'::text) OR COALESCE(((requester.permissions ->> 'departure'::text))::boolean, false)))))));

create policy admin_manages_profiles on public.user_profiles as PERMISSIVE for ALL to authenticated
  using (( SELECT private.is_rutacontrol_admin() AS is_rutacontrol_admin))
  with check (( SELECT private.is_rutacontrol_admin() AS is_rutacontrol_admin));

create policy profile_owner_or_admin_reads on public.user_profiles as PERMISSIVE for SELECT to authenticated
  using (((id = ( SELECT auth.uid() AS uid)) OR ( SELECT private.is_rutacontrol_admin() AS is_rutacontrol_admin)));

create policy "admins manage vehicles" on public.vehicles as PERMISSIVE for ALL to authenticated
  using (( SELECT private.is_admin() AS is_admin))
  with check (( SELECT private.is_admin() AS is_admin));

create policy authenticated_users_read_vehicles on public.vehicles as PERMISSIVE for SELECT to authenticated
  using (true);

create policy "drivers see assigned vehicles" on public.vehicles as PERMISSIVE for SELECT to authenticated
  using ((EXISTS ( SELECT 1
   FROM driver_vehicle_assignments a
  WHERE ((a.vehicle_id = vehicles.id) AND (a.driver_id = ( SELECT auth.uid() AS uid))))));

create policy "fuel receipt read" on storage.objects as PERMISSIVE for SELECT to authenticated
  using (((bucket_id = 'vehicle-evidence'::text) AND ((storage.foldername(name))[1] = 'fuel'::text) AND (((storage.foldername(name))[2] = (auth.uid())::text) OR ( SELECT private.is_rutacontrol_admin() AS is_rutacontrol_admin))));

create policy "fuel receipt upload" on storage.objects as PERMISSIVE for INSERT to authenticated
  with check (((bucket_id = 'vehicle-evidence'::text) AND ((storage.foldername(name))[1] = 'fuel'::text) AND ((storage.foldername(name))[2] = (auth.uid())::text) AND (EXISTS ( SELECT 1
   FROM user_profiles profile
  WHERE ((profile.id = auth.uid()) AND (profile.is_active = true) AND ((profile.role = 'admin'::text) OR COALESCE(((profile.permissions ->> 'fuel'::text))::boolean, false)))))));

create policy "odometer evidence read" on storage.objects as PERMISSIVE for SELECT to authenticated
  using (((bucket_id = 'vehicle-evidence'::text) AND (((storage.foldername(name))[2] = ( SELECT (auth.uid())::text AS uid)) OR ( SELECT private.is_rutacontrol_admin() AS is_rutacontrol_admin))));

create policy "odometer evidence upload" on storage.objects as PERMISSIVE for INSERT to authenticated
  with check (((bucket_id = 'vehicle-evidence'::text) AND ((storage.foldername(name))[1] = 'odometer'::text) AND ((storage.foldername(name))[2] = ( SELECT (auth.uid())::text AS uid))));

-- ======================================================================
-- BUCKETS DE STORAGE
-- ======================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('vehicle-evidence', 'vehicle-evidence', f, 10485760, '{image/jpeg,image/png,image/webp}');
