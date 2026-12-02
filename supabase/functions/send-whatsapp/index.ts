import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const WHATSAPP_ACCESS_TOKEN = Deno.env.get('WHATSAPP_ACCESS_TOKEN')!;
const PHONE_NUMBER_ID = '1022619870944360';

const TEMPLATE_MAP: Record<string, string> = {
  cita_confirmada:  'naiqo_cita_confirmada',
  cita_recordatorio: 'naiqo_cita_recordatorio',
  cita_pendiente:   'naiqo_cita_pendiente',
  cita_modificada:  'naiqo_cita_modificada',
  cita_cancelada:   'naiqo_cita_cancelada',
};

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function normalizePhone(phone: string): string {
  // Strip spaces, dashes, parentheses
  let p = phone.replace(/[\s\-().]/g, '');
  // Add Spain prefix if no country code
  if (p.startsWith('6') || p.startsWith('7') || p.startsWith('9')) {
    p = '34' + p;
  }
  // Remove leading +
  if (p.startsWith('+')) p = p.slice(1);
  return p;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { type, to, clientName, serviceName, salonName, date, time } = await req.json();

    if (!to) {
      return new Response(JSON.stringify({ error: 'Falta número de destino' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const templateName = TEMPLATE_MAP[type];
    if (!templateName) {
      return new Response(JSON.stringify({ error: `Tipo desconocido: ${type}` }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const toPhone = normalizePhone(to);

    const response = await fetch(
      `https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}/messages`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${WHATSAPP_ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: toPhone,
          type: 'template',
          template: {
            name: templateName,
            language: { code: 'es' },
            components: [
              {
                type: 'body',
                parameters: [
                  { type: 'text', text: clientName || '' },
                  { type: 'text', text: serviceName || '' },
                  { type: 'text', text: salonName || '' },
                  { type: 'text', text: date || '' },
                  { type: 'text', text: time || '' },
                ],
              },
            ],
          },
        }),
      }
    );

    const result = await response.json();

    if (!response.ok) {
      console.error('WhatsApp API error:', JSON.stringify(result));
      throw new Error(result.error?.message || 'Error enviando WhatsApp');
    }

    return new Response(JSON.stringify({ success: true, messageId: result.messages?.[0]?.id }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  } catch (error) {
    console.error('Error:', error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : 'Error desconocido' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
