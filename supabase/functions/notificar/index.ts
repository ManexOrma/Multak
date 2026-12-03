// Envía las notificaciones push de Multak (Web Push con VAPID).
//
// La llama la app justo después de poner una multa, registrar un pago o pedir entrar
// en un equipo: { tipo: 'multa' | 'pago' | 'solicitud', id } (en «solicitud», el id es el
// del equipo). La función comprueba que quien llama acaba de hacer eso de verdad
// (creado_por y hace poco), busca a quién avisar y envía a todos sus dispositivos:
//   multa     → al multado, y al resto del equipo («multa para Unai…»);
//   pago      → a quien le apuntan el pago;
//   solicitud → a los admins.
// Las suscripciones que el servicio de push da por muertas (404/410) se borran.
//
// Secretos (supabase secrets set): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT.
// SUPABASE_URL, SUPABASE_ANON_KEY y SUPABASE_SERVICE_ROLE_KEY los pone Supabase.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { alAzar, enviarAUsuarios, euros, type Idioma, type Mensaje } from '../_shared/push.ts';

type Tipo = 'multa' | 'pago' | 'solicitud';

interface Aviso {
  usuarios: string[];
  /** Por idioma; se llama una vez por dispositivo (las frases salen al azar). */
  mensaje: (idioma: Idioma) => Mensaje;
  url: string;
  etiqueta: string;
}

const deIdioma =
  (textos: Record<Idioma, { titulo: string; cuerpos: string[] }>) =>
  (idioma: Idioma): Mensaje => ({
    titulo: textos[idioma].titulo,
    cuerpo: alAzar(textos[idioma].cuerpos),
  });

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

// Solo se avisa de lo que se acaba de hacer (evita reenvíos de cosas viejas).
const RECIENTE_MS = 10 * 60 * 1000;

const responder = (cuerpo: unknown, estado = 200) =>
  new Response(JSON.stringify(cuerpo), {
    status: estado,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });

Deno.serve(async (peticion) => {
  if (peticion.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (peticion.method !== 'POST') return responder({ error: 'método' }, 405);

  // Quién llama (con su propio token).
  const cliente = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: peticion.headers.get('Authorization') ?? '' } },
  });
  const {
    data: { user },
  } = await cliente.auth.getUser();
  if (!user) return responder({ error: 'sesión' }, 401);

  let datos: { tipo?: Tipo; id?: string };
  try {
    datos = await peticion.json();
  } catch {
    return responder({ error: 'json' }, 400);
  }
  if (!datos.id || !['multa', 'pago', 'solicitud'].includes(datos.tipo ?? '')) {
    return responder({ error: 'datos' }, 400);
  }

  // Lecturas y envío con service_role (salta RLS): solo aquí, en el servidor.
  const admin = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );

  const avisos = await prepararAvisos(admin, datos.tipo!, datos.id, user.id);
  let enviados = 0;
  for (const aviso of avisos) {
    // A quien hace la acción no se le avisa de lo que él mismo ha hecho.
    const destinatarios = aviso.usuarios.filter((u) => u !== user.id);
    enviados += await enviarAUsuarios(
      admin,
      destinatarios,
      aviso.mensaje,
      aviso.url,
      aviso.etiqueta,
    );
  }
  return responder({ enviados });
});

// deno-lint-ignore no-explicit-any
type Admin = any;

async function prepararAvisos(
  admin: Admin,
  tipo: Tipo,
  id: string,
  quien: string,
): Promise<Aviso[]> {
  const reciente = (creado: string) => Date.now() - new Date(creado).getTime() < RECIENTE_MS;

  if (tipo === 'multa') {
    const { data: m } = await admin
      .from('multas')
      .select(
        'equipo_id, miembro_id, concepto, importe_centimos, creado_en, creado_por, equipos(nombre), miembros!multas_miembro_fkey(nombre, usuario_id)',
      )
      .eq('id', id)
      .maybeSingle();
    if (!m || m.creado_por !== quien || !reciente(m.creado_en)) return [];
    const concepto: string = m.concepto;
    const importe = euros(m.importe_centimos);
    const equipo: string = m.equipos.nombre;
    const nombre: string = m.miembros?.nombre ?? '';
    const multado: string | null = m.miembros?.usuario_id ?? null;
    const url = `/e/${m.equipo_id}/jugador/${m.miembro_id}`;
    const avisos: Aviso[] = [];

    // Al multado.
    if (multado) {
      avisos.push({
        usuarios: [multado],
        mensaje: deIdioma({
          eu: {
            titulo: 'Multa berria 🟨',
            cuerpos: [
              `${concepto} · ${importe}. Atera zorroa! (${equipo})`,
              `${concepto} · ${importe}. Poltsak eskerrak ematen dizkizu. (${equipo})`,
              `${concepto} · ${importe}. Hurrengoan, aitzaki gutxiago. (${equipo})`,
            ],
          },
          es: {
            titulo: 'Nueva multa 🟨',
            cuerpos: [
              `${concepto} · ${importe}. ¡Saca la cartera! (${equipo})`,
              `${concepto} · ${importe}. El bote te lo agradece. (${equipo})`,
              `${concepto} · ${importe}. A la próxima, menos excusas. (${equipo})`,
            ],
          },
        }),
        url,
        etiqueta: `multa-${id}`,
      });
    }

    // Al resto del equipo: que se sepa a quién le ha caído.
    const { data: resto } = await admin
      .from('miembros')
      .select('usuario_id')
      .eq('equipo_id', m.equipo_id)
      .eq('activo', true)
      .not('usuario_id', 'is', null);
    const otros = (resto ?? [])
      .map((x: { usuario_id: string }) => x.usuario_id)
      .filter((u: string) => u !== multado);
    avisos.push({
      usuarios: otros,
      mensaje: deIdioma({
        eu: {
          titulo: `🟨 Multa: ${nombre}`,
          cuerpos: [
            `${concepto} · ${importe}. Zabaldu berria.`,
            `${nombre} erori da: ${concepto} (${importe}). Gaur poltsak gonbidatzen du.`,
            `${concepto}, ${importe}. Gaur ez zaizu zuri tokatu… oraingoz.`,
          ],
        },
        es: {
          titulo: `🟨 Multa para ${nombre}`,
          cuerpos: [
            `${concepto} · ${importe}. Que corra la voz.`,
            `${nombre} ha caído: ${concepto} (${importe}). Hoy invita el bote.`,
            `${concepto}, ${importe}. Hoy no te ha tocado a ti… de momento.`,
          ],
        },
      }),
      url,
      etiqueta: `multa-${id}-equipo`,
    });
    return avisos;
  }

  if (tipo === 'pago') {
    const { data: p } = await admin
      .from('pagos')
      .select(
        'equipo_id, miembro_id, importe_centimos, creado_en, creado_por, equipos(nombre), miembros!pagos_miembro_fkey(usuario_id)',
      )
      .eq('id', id)
      .maybeSingle();
    if (!p || p.creado_por !== quien || !reciente(p.creado_en) || !p.miembros?.usuario_id) {
      return [];
    }
    const importe = euros(p.importe_centimos);
    const equipo: string = p.equipos.nombre;
    return [
      {
        usuarios: [p.miembros.usuario_id],
        mensaje: deIdioma({
          eu: {
            titulo: 'Ordainketa apuntatuta ✅',
            cuerpos: [
              `${importe} apuntatu dizkizute ${equipo} taldean.`,
              `${importe} ${equipo} taldean. Diruzainak irribarre egin du.`,
            ],
          },
          es: {
            titulo: 'Pago registrado ✅',
            cuerpos: [
              `Te han apuntado ${importe} en ${equipo}.`,
              `${importe} en ${equipo}. El tesorero ha sonreído.`,
            ],
          },
        }),
        url: `/e/${p.equipo_id}/jugador/${p.miembro_id}`,
        etiqueta: `pago-${id}`,
      },
    ];
  }

  // Solicitud (id = equipo): quien pide entrar avisa a los admins del equipo.
  const { data: s, error } = await admin
    .from('miembros')
    .select('equipo_id, nombre, creado_en, equipos(nombre)')
    .eq('equipo_id', id)
    .eq('usuario_id', quien)
    .eq('pendiente', true)
    .maybeSingle();
  if (error) console.error('solicitud', error.message);
  if (!s || !reciente(s.creado_en)) return [];
  const { data: admins } = await admin
    .from('miembros')
    .select('usuario_id')
    .eq('equipo_id', s.equipo_id)
    .eq('rol', 'admin')
    .eq('activo', true)
    .not('usuario_id', 'is', null);
  return [
    {
      usuarios: (admins ?? []).map((a: { usuario_id: string }) => a.usuario_id),
      mensaje: deIdioma({
        eu: {
          titulo: 'Sartzeko eskaera 🙋',
          cuerpos: [`${s.equipos.nombre}: ${s.nombre} sartu nahi du.`],
        },
        es: {
          titulo: 'Quieren entrar 🙋',
          cuerpos: [`${s.nombre} quiere entrar en ${s.equipos.nombre}.`],
        },
      }),
      url: `/e/${s.equipo_id}/ajustes`,
      etiqueta: `solicitud-${id}`,
    },
  ];
}
