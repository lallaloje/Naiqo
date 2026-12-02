import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const ANTHROPIC_API_KEY    = Deno.env.get('ANTHROPIC_API_KEY')!;
const IG_ACCESS_TOKEN      = Deno.env.get('INSTAGRAM_ACCESS_TOKEN')!;
const IG_USER_ID           = Deno.env.get('INSTAGRAM_USER_ID')!;
const SUPABASE_URL         = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE     = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

// Categorías rotativas — se elige según el día de la semana
const CONTENT_CATEGORIES = ['stat', 'mistake', 'tip', 'transformation'] as const;
type Category = typeof CONTENT_CATEGORIES[number];

const CATEGORY_PROMPTS: Record<Category, string> = {
  stat: `Escribe un post de Instagram VIRAL con un DATO IMPACTANTE sobre el sector de uñas o belleza en España.
El dato debe ser sorprendente y real (o muy creíble). Ejemplos de estilo: "El 67% de las clientas no vuelven tras una mala experiencia de reserva", "Una salón de uñas pierde de media 8 citas al mes por no tener recordatorios".
Estructura:
- Línea 1: el dato en grande, con número y impacto (que enganche en los primeros 2 segundos)
- Línea 2-3: contexto y qué significa para el salón
- Línea 4: cómo evitarlo / solución (menciona Naiqo sutilmente si encaja)
- Hashtags: 6-8 muy específicos del sector

Tono: directo, basado en datos, que haga pensar. En español. SIN emojis genéricos, máximo 2 emojis relevantes.`,

  mistake: `Escribe un post de Instagram VIRAL sobre UN ERROR GRAVE que cometen los salones de uñas y que les cuesta dinero o clientes.
El error debe ser muy reconocible (que las dueñas piensen "esto me pasa a mí").
Ejemplos: no confirmar citas y tener no-shows, cobrar por adelantado en efectivo, no tener presencia online, no fidelizar clientas nuevas.
Estructura:
- Línea 1: el error, en tono de "ojalá me lo hubieran dicho antes" (muy directo, que duela un poco)
- Línea 2-3: el impacto real en euros o en clientes perdidos
- Línea 4: la solución concreta en 1 frase
- CTA: "¿Te identificas? Cuéntanos en comentarios 👇"
- Hashtags: 6-8 del sector

Tono: honesto, sin filtros, como si lo dijera una colega. En español.`,

  tip: `Escribe un post de Instagram con un TRUCO O CONSEJO MUY CONCRETO y accionable para dueñas de salones de uñas en España.
Debe ser algo que se pueda aplicar HOY, no vaguedades.
Ejemplos: "Envía un WhatsApp de confirmación 24h antes y reduce los no-shows un 40%", "Añade una foto de tus manos a la bio de Instagram y duplica las consultas".
Estructura:
- Línea 1: el tip en formato "Haz X para conseguir Y" (muy específico)
- Línea 2-3: por qué funciona y cómo implementarlo
- Línea 4: resultado esperado con número si es posible
- Hashtags: 6-8

Tono: de experta que comparte secretos. Que la gente quiera guardar el post. En español.`,

  transformation: `Escribe un post de Instagram sobre la TRANSFORMACIÓN que vive una dueña de salón de uñas cuando organiza bien su negocio con tecnología (como Naiqo).
Debe narrar un antes/después muy real y emocional.
Estructura:
- Línea 1: el ANTES (caótico, agotador, frustrante — que la gente se identifique)
- Línea 2-3: el punto de cambio y el DESPUÉS (control, tiempo libre, más ingresos)
- Línea 4: reflexión motivadora + mención de Naiqo (app.naiqo.es) como herramienta
- CTA: "¿En qué fase estás tú? 👇"
- Hashtags: 6-8

Tono: inspirador y real, como un testimonio honesto. En español.`,
};

async function generateCaption(category: Category): Promise<string> {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: 'claude-haiku-4-5',
      max_tokens: 400,
      messages: [{ role: 'user', content: CATEGORY_PROMPTS[category] }],
    }),
  });
  const data = await response.json();
  return data.content?.[0]?.text || '';
}

async function getImageUrl(category: Category): Promise<string> {
  // Imagen pública en Supabase Storage
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE);
  const { data } = supabase.storage.from('Instagram').getPublicUrl(`templates/${category}.png`);
  return data.publicUrl;
}

async function postToInstagram(imageUrl: string, caption: string): Promise<string> {
  // Paso 1: crear contenedor
  const containerRes = await fetch(
    `https://graph.facebook.com/v21.0/${IG_USER_ID}/media`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        image_url: imageUrl,
        caption,
        access_token: IG_ACCESS_TOKEN,
      }),
    }
  );
  const container = await containerRes.json();
  if (!container.id) throw new Error(`Error creando contenedor: ${JSON.stringify(container)}`);

  // Esperar a que el contenedor esté listo
  await new Promise(r => setTimeout(r, 5000));

  // Paso 2: publicar
  const publishRes = await fetch(
    `https://graph.facebook.com/v21.0/${IG_USER_ID}/media_publish`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        creation_id: container.id,
        access_token: IG_ACCESS_TOKEN,
      }),
    }
  );
  const publish = await publishRes.json();
  if (!publish.id) throw new Error(`Error publicando: ${JSON.stringify(publish)}`);
  return publish.id;
}

async function logPost(category: Category, caption: string, igPostId: string, error?: string) {
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE);
  await (supabase as any).from('instagram_posts').insert({
    category,
    caption,
    ig_post_id: igPostId || null,
    error: error || null,
    posted_at: new Date().toISOString(),
  });
}

serve(async (req) => {
  try {
    // Elegir categoría según día de la semana (rotativa)
    const dayOfWeek = new Date().getDay(); // 0=Dom … 6=Sáb
    // Publicamos Lun(1), Mié(3), Vie(5)
    const categoryIndex = [1, 3, 5].indexOf(dayOfWeek);
    // Rotar categorías: Lun=stat, Mié=mistake, Vie=tip, siguiente semana=transformation
    const weekNumber = Math.floor(Date.now() / (7 * 24 * 3600 * 1000));
    const categoryIndex = [1, 3, 5].indexOf(dayOfWeek);
    const baseIndex = categoryIndex === -1 ? 0 : categoryIndex;
    const category: Category = CONTENT_CATEGORIES[(baseIndex + weekNumber) % CONTENT_CATEGORIES.length];

    // Permitir forzar categoría desde body
    let forcedCategory: Category | null = null;
    if (req.method === 'POST') {
      try {
        const body = await req.json();
        if (body.category && CONTENT_CATEGORIES.includes(body.category)) {
          forcedCategory = body.category;
        }
      } catch (_) {}
    }
    const chosenCategory = forcedCategory ?? category;

    console.log(`Publicando categoría: ${chosenCategory}`);

    const [caption, imageUrl] = await Promise.all([
      generateCaption(chosenCategory),
      getImageUrl(chosenCategory),
    ]);

    console.log(`Caption generado (${caption.length} chars), imagen: ${imageUrl}`);

    const igPostId = await postToInstagram(imageUrl, caption);
    await logPost(chosenCategory, caption, igPostId);

    return new Response(JSON.stringify({ ok: true, igPostId, category: chosenCategory }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err: any) {
    console.error('Error en post-instagram:', err);
    await logPost('feature', '', '', err.message).catch(() => {});
    return new Response(JSON.stringify({ ok: false, error: err.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
});
