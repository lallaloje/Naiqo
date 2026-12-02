import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const VERIFY_TOKEN      = 'naiqo_webhook_2024';
const PHONE_NUMBER_ID   = '1022619870944360';
const WHATSAPP_TOKEN    = Deno.env.get('WHATSAPP_ACCESS_TOKEN')!;
const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY')!;
const SUPABASE_URL      = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

// ── Helpers ─────────────────────────────────────────────────────────────────

function normalizePhone(phone: string): string {
  let p = phone.replace(/[\s\-().+]/g, '');
  if (p.startsWith('6') || p.startsWith('7') || p.startsWith('9')) p = '34' + p;
  return p;
}

async function sendWhatsAppText(to: string, text: string) {
  await fetch(`https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'text',
      text: { body: text },
    }),
  });
}

async function getClientContext(phone: string) {
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE);
  const normalized = normalizePhone(phone); // ej: "34643119006"
  const bare = normalized.replace(/^34/, '');  // ej: "643119006"

  const now = new Date().toISOString();
  const future = new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString();

  // Buscar con RPC para normalizar teléfono en BD (quitar espacios, +, 34)
  const { data: appointments } = await supabase.rpc('search_appointments_by_phone' as any, {
    p_bare: bare,
    p_normalized: normalized,
    p_now: now,
    p_future: future,
  });

  // Fallback: búsqueda directa con múltiples variantes
  if (!appointments || appointments.length === 0) {
    const phoneVariants = [
      normalized,
      '+' + normalized,
      bare,
      bare.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3'), // "643 119 006"
      '+34' + bare,
    ];
    const { data: fallback } = await supabase
      .from('appointments')
      .select('id, client_name, start_time, status, services(name), salons(salon_name, address, city, slug)')
      .in('client_phone', phoneVariants)
      .gte('start_time', now)
      .lte('start_time', future)
      .not('status', 'eq', 'cancelled')
      .order('start_time', { ascending: true })
      .limit(5);
    return fallback || [];
  }

  return appointments;
}

async function askClaude(senderName: string, message: string, appointments: any[]): Promise<string> {
  const citasTexto = appointments.length > 0
    ? appointments.map(a => {
        const dt = new Date(a.start_time);
        const fecha = dt.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Madrid' });
        const hora  = dt.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' });
        const salon = (a.salons as any)?.salon_name || 'tu salón';
        const servicio = (a.services as any)?.name || '';
        const slug = (a.salons as any)?.slug;
        return `- ${servicio} en ${salon} el ${fecha} a las ${hora}${slug ? ` (gestionar en naiqo.es/${slug})` : ''}`;
      }).join('\n')
    : 'No tiene citas próximas registradas.';

  const systemPrompt = `Eres el asistente virtual de Naiqo, una plataforma de gestión de salones de belleza en España.
Ayudas a los clientes por WhatsApp de forma amigable, breve y en español.

Contexto del cliente:
- Nombre: ${senderName || 'cliente'}
- Citas próximas:\n${citasTexto}

Puedes ayudar con:
- Consultar sus citas próximas
- Indicar cómo modificar o cancelar (desde naiqo.es/cliente/mis-citas)
- Responder preguntas generales sobre el salón o servicios
- Recordarles que pueden reservar o gestionar sus citas en app.naiqo.es (enlace para clientes)

IMPORTANTE: Cuando menciones un enlace para reservar o gestionar citas, usa SIEMPRE app.naiqo.es — nunca naiqo.es a secas.

Responde siempre de forma concisa (máximo 3-4 líneas). No inventes información que no tienes.
Si preguntan algo que no puedes resolver, diles que contacten directamente con su salón.`;

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: 'claude-haiku-3-5',
      max_tokens: 300,
      system: systemPrompt,
      messages: [{ role: 'user', content: message }],
    }),
  });

  const data = await response.json();
  return data.content?.[0]?.text || 'Hola 👋 Soy el asistente de Naiqo. ¿En qué puedo ayudarte?';
}

// ── Servidor ─────────────────────────────────────────────────────────────────

serve(async (req) => {
  // Verificación del webhook (GET)
  if (req.method === 'GET') {
    const url = new URL(req.url);
    const mode      = url.searchParams.get('hub.mode');
    const token     = url.searchParams.get('hub.verify_token');
    const challenge = url.searchParams.get('hub.challenge');
    if (mode === 'subscribe' && token === VERIFY_TOKEN) {
      return new Response(challenge, { status: 200 });
    }
    return new Response('Forbidden', { status: 403 });
  }

  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  try {
    const body = await req.json();
    console.log('WhatsApp webhook:', JSON.stringify(body));

    const entry   = body.entry?.[0];
    const changes = entry?.changes?.[0]?.value;
    const msg     = changes?.messages?.[0];

    // Solo procesar mensajes de texto entrantes
    if (!msg || msg.type !== 'text') {
      return new Response('EVENT_RECEIVED', { status: 200 });
    }

    const fromPhone   = msg.from;                             // ej: "34643119006"
    const messageText = msg.text?.body || '';
    const senderName  = changes?.contacts?.[0]?.profile?.name || '';

    // Buscar citas del cliente
    const appointments = await getClientContext(fromPhone);

    // Generar respuesta con Claude
    const reply = await askClaude(senderName, messageText, appointments);

    // Enviar respuesta por WhatsApp
    await sendWhatsAppText(fromPhone, reply);

    return new Response('EVENT_RECEIVED', { status: 200 });
  } catch (err) {
    console.error('Webhook error:', err);
    return new Response('EVENT_RECEIVED', { status: 200 }); // Siempre 200 para Meta
  }
});
