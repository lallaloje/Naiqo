import { useState, useEffect, useRef } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import { Calendar as CalendarComponent } from "@/components/ui/calendar";
import { CheckCircle, Clock, Phone, ChevronLeft, ChevronRight, Scissors, CalendarDays, Bell, Search } from "lucide-react";

type DaySchedule = { start: number; end: number; break_start?: number; break_end?: number };
type DaySchedules = Record<string, DaySchedule>;

interface Salon {
  id: string;
  salon_name: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  bio: string | null;
  user_id: string;
  day_schedules: DaySchedules | null;
}

interface Service {
  id: string;
  name: string;
  description: string | null;
  duration_minutes: number;
  price: number | null;
  category: string | null;
}

interface SlimApt {
  start_time: string;
  end_time: string;
}

// ── Genera franjas horarias libres usando el horario real del salón ────
function generateSlots(date: Date, durationMin: number, busyApts: SlimApt[], daySchedules: DaySchedules): string[] {
  const slots: string[] = [];
  const now = new Date();
  const isToday = date.toDateString() === now.toDateString();
  const dow = date.getDay(); // 0=Dom … 6=Sáb
  const sched = daySchedules[String(dow)];
  if (!sched) return []; // día no laborable

  // Divide el día en rangos respetando la pausa si existe
  const ranges: Array<[number, number]> = sched.break_start && sched.break_end
    ? [[sched.start, sched.break_start], [sched.break_end, sched.end]]
    : [[sched.start, sched.end]];

  for (const [rangeStart, rangeEnd] of ranges) {
    for (let totalMin = rangeStart * 60; totalMin < rangeEnd * 60; totalMin += 5) {
      const h = Math.floor(totalMin / 60);
      const m = totalMin % 60;
      const slotStart = new Date(date);
      slotStart.setHours(h, m, 0, 0);
      const slotEnd = new Date(slotStart.getTime() + durationMin * 60000);

      // No mostrar horas pasadas hoy
      if (isToday && slotStart <= now) continue;
      // La cita completa debe caber dentro del rango
      const slotEndMin = slotEnd.getHours() * 60 + slotEnd.getMinutes();
      if (slotEndMin > rangeEnd * 60) continue;

      // Comprobar conflictos con citas existentes
      const conflict = busyApts.some(apt => {
        const as_ = new Date(apt.start_time).getTime();
        const ae  = new Date(apt.end_time).getTime();
        return slotStart.getTime() < ae && slotEnd.getTime() > as_;
      });

      if (!conflict) {
        slots.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
      }
    }
  }
  return slots;
}

// Obtiene el offset real de Europe/Madrid para una fecha dada (respeta cambio de hora)
function getSpainOffset(date: Date): string {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), 12));
  const tz = new Intl.DateTimeFormat('en', { timeZone: 'Europe/Madrid', timeZoneName: 'longOffset' })
    .formatToParts(d)
    .find(p => p.type === 'timeZoneName')?.value ?? 'GMT+02:00';
  return tz.replace('GMT', '');
}

async function upsertClientToSalon(userId: string, name: string, email: string | null, phone: string | null) {
  try {
    // Buscar si ya existe por teléfono o email para no duplicar
    let existingId: string | null = null;
    if (phone) {
      const { data } = await (supabase as any)
        .from('salon_clients').select('id').eq('user_id', userId).eq('phone', phone).maybeSingle();
      existingId = data?.id ?? null;
    }
    if (!existingId && email) {
      const { data } = await (supabase as any)
        .from('salon_clients').select('id').eq('user_id', userId).eq('email', email).maybeSingle();
      existingId = data?.id ?? null;
    }
    if (existingId) {
      await (supabase as any).from('salon_clients').update({ phone, email }).eq('id', existingId);
    } else {
      await (supabase as any).from('salon_clients').upsert(
        { user_id: userId, name, phone, email },
        { onConflict: 'user_id,name' }
      );
    }
  } catch (_) {}
}

const PublicBooking = () => {
  const { centerId: salonId } = useParams<{ centerId: string }>();
  const [searchParams] = useSearchParams();
  const preselectedServiceId = searchParams.get('service');
  const [salon, setSalon]             = useState<Salon | null>(null);
  const [services, setServices]       = useState<Service[]>([]);
  const [selectedService, setSelectedService] = useState<Service | null>(null);
  const [extraServices, setExtraServices] = useState<Service[]>([]);
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [busyApts, setBusyApts]       = useState<SlimApt[]>([]);
  const [slots, setSlots]             = useState<string[]>([]);
  const [selectedSlot, setSelectedSlot] = useState<string>('');
  const [step, setStep]               = useState<1 | 2 | 3>(1);
  const [isLoading, setIsLoading]     = useState(false);
  const [done, setDone]               = useState(false);
  const [directlyConfirmed, setDirectlyConfirmed] = useState(false);
  const [notFound, setNotFound]       = useState(false);
  const [disabledDates, setDisabledDates] = useState<Set<string>>(new Set());
  const { toast } = useToast();

  const [form, setForm] = useState({
    client_name: '', client_email: '', client_phone: '', notes: ''
  });
  const [showWaitlistForm, setShowWaitlistForm] = useState(false);
  const [waitlistForm, setWaitlistForm] = useState({ name: '', phone: '', email: '' });
  const [waitlistSent, setWaitlistSent] = useState(false);
  const [waitlistSaving, setWaitlistSaving] = useState(false);
  const [clientSuggestions, setClientSuggestions] = useState<Array<{name:string;phone:string;email:string}>>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [serviceSearch, setServiceSearch] = useState('');
  const phoneSearchTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Pre-rellenar formulario con datos de sesión si la clienta está logueada
  useEffect(() => {
    supabase.auth.getSession().then(async ({ data }) => {
      if (!data.session) return;
      const user = data.session.user;
      // Verificar que no es un salón
      const { data: salon } = await supabase.from('salons').select('id').eq('user_id', user.id).maybeSingle();
      if (salon) return;
      const name = user.user_metadata?.display_name || '';
      const email = user.email || '';
      // Buscar teléfono en client_profiles
      const { data: profile } = await supabase.from('client_profiles' as any).select('phone').eq('user_id', user.id).maybeSingle();
      const phone = (profile as any)?.phone || '';
      setForm(f => ({
        ...f,
        client_name: f.client_name || name,
        client_email: f.client_email || email,
        client_phone: f.client_phone || phone,
      }));
    });
  }, []);

  // Guardar salonId para auto-registrar clienta al crear cuenta desde este salón
  useEffect(() => {
    if (salonId) {
      try { sessionStorage.setItem('naiqo_pending_salon_id', salonId); } catch (_) {}
    }
  }, [salonId]);

  // ── Sobreescribir manifest PWA con URL real (para que iOS la lea correctamente) ──
  useEffect(() => {
    if (!salonId) return;

    // Apuntar al manifest dinámico real (no blob URL — iOS no lee blob URLs para PWA)
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (link) link.href = `/api/manifest/${salonId}`;

    // Meta tags para iOS
    const setMeta = (name: string, content: string) => {
      let el = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
      if (!el) { el = document.createElement('meta'); el.name = name; document.head.appendChild(el); }
      el.content = content;
    };
    const setLink = (rel: string, href: string) => {
      let el = document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
      if (!el) { el = document.createElement('link'); el.rel = rel; document.head.appendChild(el); }
      el.href = href;
    };
    setMeta('apple-mobile-web-app-capable', 'yes');
    setMeta('apple-mobile-web-app-status-bar-style', 'default');
    setMeta('apple-mobile-web-app-title', 'Reservas');
    setLink('apple-touch-icon', '/NAIQO_Logo_Magenta_Transparent.png');
  }, [salonId]);

  // Actualizar nombre en el manifest cuando llegan los datos del salón
  // Actualizar título Apple con nombre del salón cuando llegan los datos
  useEffect(() => {
    if (!salon?.salon_name) return;
    const el = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
    if (el) el.content = salon.salon_name;
  }, [salon?.salon_name]);

  // ── Guardar slug en localStorage para redirección cuando la clienta abre la PWA ──
  useEffect(() => {
    if (salonId) localStorage.setItem('naiqo_client_booking', salonId);
  }, [salonId]);

  // ── Cargar salón (via RPC para evitar RLS) ─────────────────────
  useEffect(() => {
    if (!salonId) return;
    let loaded = false;
    const load = async () => {
      const { data, error } = await supabase.rpc('get_salon_for_booking', { p_salon_id: salonId });
      if (error || !data || data.length === 0) { setNotFound(true); return; }
      loaded = true;
      setSalon(data[0] as Salon);
    };
    load();
    const t = setTimeout(() => { if (!loaded) setNotFound(true); }, 8000);
    return () => clearTimeout(t);
  }, [salonId]);

  // ── Cargar servicios (via RPC) ──────────────────────────────────
  useEffect(() => {
    if (!salon) return;
    const load = async () => {
      const { data } = await supabase.rpc('get_services_for_booking', { p_salon_id: salonId });
      const svcs = (data as Service[]) || [];
      setServices(svcs);
      if (preselectedServiceId) {
        const match = svcs.find(s => s.id === preselectedServiceId);
        if (match) { setSelectedService(match); setStep(2); }
      }
    };
    load();
  }, [salon]);

  // ── Cargar citas ocupadas (via RPC) ────────────────────────────
  useEffect(() => {
    if (!salonId || !selectedService) return;
    const pad = (n: number) => String(n).padStart(2, '0');
    const dateStr = `${selectedDate.getFullYear()}-${pad(selectedDate.getMonth()+1)}-${pad(selectedDate.getDate())}`;
    const load = async () => {
      const { data } = await supabase.rpc('get_busy_slots', { p_salon_id: salonId, p_date: dateStr });
      setBusyApts((data as SlimApt[]) || []);
    };
    load();
  }, [selectedDate, selectedService, salonId]);

  // ── Recalcular franjas cuando cambia busy o servicio ───────────
  const totalDuration = (selectedService?.duration_minutes || 0) + extraServices.reduce((s, x) => s + x.duration_minutes, 0);
  const totalPrice    = (selectedService?.price || 0) + extraServices.reduce((s, x) => s + (x.price || 0), 0);

  useEffect(() => {
    if (!selectedService || !salon) return;
    const s = generateSlots(selectedDate, totalDuration, busyApts, salon.day_schedules || {});
    setSlots(s);
    setSelectedSlot('');
    // Marcar día como completo si es laborable pero no tiene huecos
    if (s.length === 0) {
      const dow = selectedDate.getDay();
      const hasSched = !!(salon.day_schedules || {})[String(dow)];
      if (hasSched) {
        const pad = (n: number) => String(n).padStart(2, '0');
        const key = `${selectedDate.getFullYear()}-${pad(selectedDate.getMonth()+1)}-${pad(selectedDate.getDate())}`;
        setDisabledDates(prev => new Set([...prev, key]));
      }
    }
  }, [busyApts, selectedService, extraServices, selectedDate, salon]);

  // ── Buscar cliente por teléfono al escribir ────────────────────
  const handlePhoneChange = (phone: string) => {
    setForm(f => ({ ...f, client_phone: phone }));
    if (phoneSearchTimeout.current) clearTimeout(phoneSearchTimeout.current);
    if (phone.replace(/\D/g,'').length < 6) { setClientSuggestions([]); return; }
    phoneSearchTimeout.current = setTimeout(async () => {
      const { data } = await supabase.rpc('lookup_client_by_phone', { p_salon_id: salonId, p_phone: phone });
      if (data && data.length > 0) { setClientSuggestions(data as any[]); setShowSuggestions(true); }
      else setClientSuggestions([]);
    }, 400);
  };

  const applySuggestion = (c: { name: string; phone: string; email: string }) => {
    setForm(f => ({ ...f, client_name: c.name, client_phone: c.phone, client_email: c.email || '' }));
    setShowSuggestions(false);
  };

  // ── Enviar confirmaciones (email, push, WhatsApp) ─────────────
  const sendConfirmations = async (start: Date, localDate: string, localTime: string, phoneOverride?: string) => {
    if (!selectedService || !salon) return;
    const date = localDate;
    const time = localTime;
    const clientPhone = phoneOverride ?? form.client_phone;
    if (form.client_email) {
      supabase.functions.invoke('send-booking-confirmation', {
        body: {
          clientName:      form.client_name,
          clientEmail:     form.client_email,
          salonName:       salon.salon_name || salonDisplayName,
          salonPhone:      salon.phone || null,
          salonAddress:    [salon.address, salon.city].filter(Boolean).join(', ') || null,
          serviceName:     selectedService.name,
          startTime:       start.toISOString(),
          localDate,
          localTime,
          durationMinutes: selectedService.duration_minutes,
        },
      }).catch(console.error);
    }
    supabase.functions.invoke('send-push', {
      body: {
        user_id: salon.user_id,
        title:   '💅 Nueva reserva online',
        body:    `${form.client_name} · ${selectedService.name} · ${date} a las ${time}`,
        url:     '/gestion-citas',
      },
    }).catch(console.error);
    if (clientPhone) {
      const waBody = {
        type:        'cita_confirmada',
        to:          clientPhone,
        clientName:  form.client_name,
        serviceName: selectedService.name,
        salonName:   salon.salon_name || salonDisplayName,
        date,
        time,
      };
      supabase.functions.invoke('send-whatsapp', { body: waBody })
        .then(({ error }) => {
          if (error) {
            // Reintentar una vez tras 3 segundos
            setTimeout(() => {
              supabase.functions.invoke('send-whatsapp', { body: waBody }).catch(console.error);
            }, 3000);
          }
        })
        .catch(() => {
          setTimeout(() => {
            supabase.functions.invoke('send-whatsapp', { body: waBody }).catch(console.error);
          }, 3000);
        });
    }
  };

  // ── Confirmar reserva con pago Stripe ──────────────────────────
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedService || !selectedSlot || !salon) return;
    setIsLoading(true);

    try {
      const pad2 = (n: number) => String(n).padStart(2, '0');
      const dateStr = `${selectedDate.getFullYear()}-${pad2(selectedDate.getMonth()+1)}-${pad2(selectedDate.getDate())}`;
      const offset = getSpainOffset(selectedDate);
      const start  = new Date(`${dateStr}T${selectedSlot}:00${offset}`);
      const end    = new Date(start.getTime() + totalDuration * 60000);
      const additionalServicesData = extraServices.map(s => ({ service_id: s.id, name: s.name, price: s.price || 0, duration_minutes: s.duration_minutes }));

      // Asegurar que el teléfono del perfil está cargado (por si el useEffect no terminó)
      let resolvedPhone = form.client_phone;
      if (!resolvedPhone) {
        const { data: { user } } = await supabase.auth.getUser();
        if (user) {
          const { data: profile } = await supabase.from('client_profiles' as any).select('phone').eq('user_id', user.id).maybeSingle();
          resolvedPhone = (profile as any)?.phone || '';
          if (resolvedPhone) setForm(f => ({ ...f, client_phone: resolvedPhone }));
        }
      }

      // Hora local española (para pasar a las Edge Functions sin depender de Intl en Deno)
      const localDate = selectedDate.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      const localTime = selectedSlot;

      // Siempre se exige tarjeta (política de cancelación), tenga o no precio el servicio:
      // comprobar tarjeta guardada o ir a Stripe
      {
        // Comprobar si ya tiene tarjeta guardada
        const { data: cardCheck } = await supabase.functions.invoke('check-saved-card', {
          body: { clientEmail: form.client_email || null, clientPhone: form.client_phone || null },
        });

        if (cardCheck?.saved) {
          // Usar tarjeta guardada — crear cita directamente
          const { data: bookingData, error: bookingError } = await supabase.functions.invoke('create-booking-with-saved-card', {
            body: {
              salonId,
              userId:                  salon.user_id,
              serviceId:               selectedService.id,
              serviceName:             selectedService.name,
              servicePrice:            totalPrice,
              additionalServices:      additionalServicesData,
              clientName:              form.client_name,
              clientEmail:             form.client_email,
              clientPhone:             form.client_phone,
              startTime:               start.toISOString(),
              endTime:                 end.toISOString(),
              notes:                   form.notes,
              stripeCustomerId:        cardCheck.stripe_customer_id,
              stripePaymentMethodId:   cardCheck.stripe_payment_method_id,
              localDate,
              localTime,
            },
          });
          if (bookingError || !bookingData?.success) throw new Error(bookingData?.error || 'Error al crear la reserva');
          upsertClientToSalon(salon.user_id, form.client_name, form.client_email || null, form.client_phone || null);
          await sendConfirmations(start, localDate, localTime);
          setDirectlyConfirmed(true);
          setDone(true);
          return;
        } else {
          // Sin tarjeta guardada → ir a Stripe
          const { data, error } = await supabase.functions.invoke('create-setup-checkout', {
            body: {
              salonId,
              userId:             salon.user_id,
              serviceId:          selectedService.id,
              serviceName:        selectedService.name,
              servicePrice:       totalPrice,
              additionalServices: JSON.stringify(additionalServicesData),
              clientName:         form.client_name,
              clientEmail:        form.client_email,
              clientPhone:        form.client_phone,
              startTime:          start.toISOString(),
              endTime:            end.toISOString(),
              notes:              form.notes,
              origin:             window.location.origin,
              localDate,
              localTime,
            }
          });
          if (error || !data?.url) throw new Error(data?.error || 'Error al procesar la reserva');
          window.location.href = data.url;
          return;
        }
      }

      // Si no tiene precio → crear cita directamente (sin pago)
      const { error } = await supabase.from('appointments').insert({
        salon_id:            salonId,
        user_id:             salon.user_id,
        service_id:          selectedService.id,
        client_name:         form.client_name,
        client_email:        form.client_email || null,
        client_phone:        resolvedPhone || null,
        start_time:          start.toISOString(),
        end_time:            end.toISOString(),
        status:              'confirmed',
        source:              'online',
        notes:               form.notes || null,
        additional_services: additionalServicesData.length > 0 ? additionalServicesData : null,
      } as any);
      if (error) throw error;

      // Añadir clienta a salon_clients permanentemente
      upsertClientToSalon(salon.user_id, form.client_name, form.client_email || null, form.client_phone || null);

      await sendConfirmations(start, localDate, localTime, resolvedPhone || undefined);
      setDone(true);
    } catch (err: any) {
      toast({ title: 'Error', description: err?.message || 'No se pudo crear la cita.', variant: 'destructive' });
    } finally {
      setIsLoading(false);
    }
  };

  // ── Pantalla: no encontrado ─────────────────────────────────────
  if (notFound) return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-gradient-to-br from-pink-50 to-purple-50">
      <Card className="max-w-md w-full text-center">
        <CardContent className="pt-8 pb-8">
          <Scissors className="w-12 h-12 mx-auto mb-4 text-muted-foreground/40" />
          <p className="font-semibold text-lg mb-2">Salón no encontrado</p>
          <p className="text-muted-foreground text-sm">Este enlace de reservas no es válido.</p>
        </CardContent>
      </Card>
    </div>
  );

  // ── Pantalla: cargando ──────────────────────────────────────────
  if (!salon) return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-pink-50 to-purple-50">
      <p className="text-muted-foreground">Cargando...</p>
    </div>
  );

  // ── Pantalla: reserva completada ────────────────────────────────
  if (done) {
    const gcalUrl = (() => {
      if (!selectedService || !selectedSlot) return null;
      const [hh, mm] = selectedSlot.split(':').map(Number);
      const start = new Date(selectedDate);
      start.setHours(hh, mm, 0, 0);
      const end = new Date(start.getTime() + selectedService.duration_minutes * 60000);
      const fmt = (d: Date) => d.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
      const params = new URLSearchParams({
        action: 'TEMPLATE',
        text: `${selectedService.name} — ${salon.salon_name}`,
        dates: `${fmt(start)}/${fmt(end)}`,
        details: `Cita en ${salon.salon_name}`,
      });
      return `https://calendar.google.com/calendar/render?${params.toString()}`;
    })();

    return (
      <div className="min-h-screen flex items-center justify-center p-6 bg-gradient-to-br from-pink-50 to-purple-50">
        <Card className="max-w-md w-full">
          <CardContent className="pt-8 pb-8 text-center space-y-4">
            <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mx-auto">
              <CheckCircle className="w-10 h-10 text-green-600" />
            </div>
            <div>
              <h2 className="text-xl font-bold mb-1">{directlyConfirmed ? '¡Cita confirmada! 🎉' : '¡Cita solicitada! 🎉'}</h2>
              <p className="text-muted-foreground text-sm">
                {directlyConfirmed ? `Tu cita en ${salon.salon_name} está confirmada.` : `${salon.salon_name} confirmará tu cita en breve.`}
              </p>
            </div>
            <div className="bg-muted rounded-lg p-4 text-left space-y-2 text-sm">
              <p><strong>Salón:</strong> {salon.salon_name}</p>
              {(salon.address || salon.city) && (
                <p>📍 {[salon.address, salon.city].filter(Boolean).join(', ')}</p>
              )}
              <p><strong>Servicio:</strong> {selectedService?.name}</p>
              <p><strong>Fecha:</strong> {selectedDate.toLocaleDateString('es-ES', { weekday:'long', day:'numeric', month:'long', year:'numeric' })}</p>
              <p><strong>Hora:</strong> {selectedSlot}</p>
              <p><strong>Nombre:</strong> {form.client_name}</p>
            </div>
            {gcalUrl && (
              <a
                href={gcalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-center gap-2 w-full bg-white border border-gray-200 rounded-lg py-2.5 px-4 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
              >
                <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none">
                  <rect x="3" y="4" width="18" height="18" rx="2" stroke="#4285F4" strokeWidth="1.8"/>
                  <path d="M16 2v4M8 2v4M3 10h18" stroke="#4285F4" strokeWidth="1.8" strokeLinecap="round"/>
                  <text x="12" y="19" textAnchor="middle" fontSize="7" fontWeight="bold" fill="#4285F4">G</text>
                </svg>
                Añadir a Google Calendar
              </a>
            )}
            <p className="text-sm text-muted-foreground">
              Puedes modificar o cancelar tu cita desde la sección <strong>Mis citas</strong> de la app.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const salonDisplayName = salon.salon_name || 'Tu salón de uñas';

  return (
    <div className="min-h-screen bg-gradient-to-br from-pink-50 to-purple-50 py-8 px-4">
      <div className="max-w-xl mx-auto space-y-5">

        {/* Header del salón */}
        <Card className="bg-white/80 backdrop-blur">
          <CardContent className="py-5">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 bg-gradient-to-br from-pink-400 to-purple-500 rounded-xl flex items-center justify-center text-white font-bold text-lg shrink-0">
                {salonDisplayName[0]?.toUpperCase()}
              </div>
              <div className="flex-1 min-w-0">
                <h1 className="text-xl font-bold">{salonDisplayName}</h1>
                {salon.bio && <p className="text-sm text-muted-foreground mt-0.5 leading-snug">{salon.bio}</p>}
                <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-sm text-muted-foreground mt-0.5">
                  {salon.phone && <span className="flex items-center gap-1"><Phone className="w-3.5 h-3.5" />{salon.phone}</span>}
                  {(salon.address || salon.city) && <span className="flex items-center gap-1">📍 {[salon.address, salon.city].filter(Boolean).join(', ')}</span>}
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 flex items-center gap-1.5 text-xs"
                onClick={() => window.location.href = `/cliente/mis-citas?salon=${salonId}`}
              >
                <CalendarDays className="w-3.5 h-3.5" />
                Mis citas
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Pasos */}
        <div className="flex items-center gap-2 text-sm">
          {(['1. Servicio', '2. Fecha y hora', '3. Tus datos'] as const).map((label, i) => (
            <div key={i} className="flex items-center gap-2 flex-1">
              <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0
                ${step === i+1 ? 'bg-primary text-white' : step > i+1 ? 'bg-green-500 text-white' : 'bg-muted text-muted-foreground'}`}>
                {step > i+1 ? '✓' : i+1}
              </div>
              <span className={step === i+1 ? 'font-medium text-foreground' : 'text-muted-foreground hidden sm:inline'}>
                {label.split('. ')[1]}
              </span>
              {i < 2 && <div className="flex-1 h-px bg-muted" />}
            </div>
          ))}
        </div>

        {/* ── PASO 1: Elegir servicio ── */}
        {step === 1 && (
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">¿Qué servicio quieres?</CardTitle>
              <CardDescription>Elige el servicio que te interesa</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {services.length === 0 ? (
                <p className="text-muted-foreground text-center py-6">Este salón aún no tiene servicios publicados.</p>
              ) : (() => {
                const q = serviceSearch.trim().toLowerCase();
                const filtered = q ? services.filter(s => s.name.toLowerCase().includes(q) || (s.category || '').toLowerCase().includes(q)) : services;
                const cats = Array.from(new Set(filtered.map(s => s.category || 'Otros')));
                return (
                  <>
                    <div className="relative mb-1">
                      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                      <Input
                        placeholder="Buscar servicio..."
                        value={serviceSearch}
                        onChange={e => setServiceSearch(e.target.value)}
                        className="pl-9"
                      />
                    </div>
                    {filtered.length === 0 && (
                      <p className="text-muted-foreground text-center py-4 text-sm">No se encontraron servicios</p>
                    )}
                    {cats.map(cat => (
                  <div key={cat} className="space-y-2">
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide pt-1">{cat}</p>
                    {filtered.filter(s => (s.category || 'Otros') === cat).map(svc => (
                      <div
                        key={svc.id}
                        onClick={() => { setSelectedService(svc); setStep(2); }}
                        className={`p-4 border-2 rounded-xl cursor-pointer transition-all hover:shadow-md
                          ${selectedService?.id === svc.id ? 'border-primary bg-primary/5' : 'border-muted hover:border-primary/40'}`}
                      >
                        <div className="flex justify-between items-start gap-3">
                          <div className="flex-1 min-w-0">
                            <p className="font-semibold">{svc.name}</p>
                            {svc.description && <p className="text-sm text-muted-foreground mt-0.5">{svc.description}</p>}
                            <Badge variant="outline" className="mt-2 text-xs">
                              <Clock className="w-3 h-3 mr-1" />{svc.duration_minutes} min
                            </Badge>
                          </div>
                          {svc.price && (
                            <p className="font-bold text-lg text-primary shrink-0 ml-4">€{svc.price}</p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
                  </>
                );
              })()}
            </CardContent>
          </Card>
        )}

        {/* ── PASO 2: Fecha y hora ── */}
        {step === 2 && selectedService && (
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="icon" className="w-8 h-8" onClick={() => { setStep(1); setExtraServices([]); }}>
                  <ChevronLeft className="w-4 h-4" />
                </Button>
                <div>
                  <CardTitle className="text-lg">Elige fecha y hora</CardTitle>
                  <CardDescription>
                    {[selectedService, ...extraServices].map(s => s.name).join(' + ')}
                    {' · '}{totalDuration} min
                    {totalPrice > 0 && ` · €${totalPrice}`}
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            {/* ── Servicios seleccionados + añadir más ── */}
            <div className="px-6 pb-2 space-y-2">
              {/* Chips de servicios */}
              <div className="flex flex-wrap gap-2">
                <span className="inline-flex items-center gap-1 bg-primary/10 text-primary text-xs font-semibold px-3 py-1.5 rounded-full">
                  {selectedService.name}
                  {selectedService.price ? ` · €${selectedService.price}` : ''}
                </span>
                {extraServices.map((svc, i) => (
                  <span key={svc.id} className="inline-flex items-center gap-1 bg-purple-100 text-purple-700 text-xs font-semibold px-3 py-1.5 rounded-full">
                    {svc.name}
                    {svc.price ? ` · €${svc.price}` : ''}
                    <button
                      type="button"
                      onClick={() => setExtraServices(prev => prev.filter((_, idx) => idx !== i))}
                      className="ml-1 text-purple-400 hover:text-purple-700 leading-none"
                    >×</button>
                  </span>
                ))}
              </div>
              {/* Selector de servicios extra */}
              {services.filter(s => s.id !== selectedService.id && !extraServices.find(e => e.id === s.id)).length > 0 && (
                <details className="group">
                  <summary className="cursor-pointer text-xs text-primary font-semibold flex items-center gap-1 py-1 list-none">
                    <span className="text-base leading-none">+</span> Añadir otro servicio
                  </summary>
                  <div className="mt-2 space-y-1 max-h-48 overflow-y-auto pr-1">
                    {services
                      .filter(s => s.id !== selectedService.id && !extraServices.find(e => e.id === s.id))
                      .map(svc => (
                        <button
                          key={svc.id}
                          type="button"
                          onClick={() => setExtraServices(prev => [...prev, svc])}
                          className="w-full text-left flex justify-between items-center px-3 py-2 rounded-lg border border-gray-100 hover:border-primary/40 hover:bg-primary/5 transition-colors text-sm"
                        >
                          <span className="font-medium">{svc.name}
                            <span className="text-xs text-muted-foreground ml-2">{svc.duration_minutes} min</span>
                          </span>
                          {svc.price && <span className="text-primary font-semibold">€{svc.price}</span>}
                        </button>
                      ))
                    }
                  </div>
                </details>
              )}
            </div>
            <CardContent className="space-y-5">
              <CalendarComponent
                mode="single"
                selected={selectedDate}
                onSelect={date => { if (date) { setSelectedDate(date); setSelectedSlot(''); } }}
                disabled={(date: Date) => {
                  if (date < new Date(new Date().setHours(0,0,0,0))) return true;
                  if (salon?.day_schedules) {
                    const dow = String(date.getDay());
                    if (!(salon.day_schedules as any)[dow]) return true;
                  }
                  const pad = (n: number) => String(n).padStart(2, '0');
                  const key = `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}`;
                  return disabledDates.has(key);
                }}
                className="rounded-xl border w-full"
                weekStartsOn={1}
              />

              <div>
                <p className="font-medium mb-3 text-sm">Horarios disponibles</p>
                {slots.length === 0 ? (
                  <div className="bg-muted/50 rounded-xl p-4 text-center space-y-3">
                    <p className="text-muted-foreground text-sm">
                      {(() => {
                        if (salon?.day_schedules) {
                          const dow = String(selectedDate.getDay());
                          const sched = (salon.day_schedules as any)[dow];
                          if (!sched) return 'Este día el salón está cerrado. Elige otro día.';
                        }
                        return 'No hay horarios disponibles para este día. Prueba con otro día.';
                      })()}
                    </p>
                    {waitlistSent ? (
                      <div className="flex items-center justify-center gap-2 text-green-600 text-sm font-medium">
                        <CheckCircle className="w-4 h-4" />
                        ¡Apuntada! Te avisaremos cuando haya un hueco.
                      </div>
                    ) : !showWaitlistForm ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="gap-1.5"
                        onClick={() => setShowWaitlistForm(true)}
                      >
                        <Bell className="w-3.5 h-3.5" />
                        Apuntarme a la lista de espera
                      </Button>
                    ) : (
                      <div className="text-left space-y-2 mt-2">
                        <p className="text-xs font-medium text-center text-muted-foreground mb-1">Déjanos tus datos y te avisamos</p>
                        <Input
                          placeholder="Tu nombre *"
                          value={waitlistForm.name}
                          onChange={e => setWaitlistForm(f => ({ ...f, name: e.target.value }))}
                          className="h-9 text-sm"
                        />
                        <Input
                          placeholder="Teléfono"
                          type="tel"
                          value={waitlistForm.phone}
                          onChange={e => setWaitlistForm(f => ({ ...f, phone: e.target.value }))}
                          className="h-9 text-sm"
                        />
                        <Input
                          placeholder="Email"
                          type="email"
                          value={waitlistForm.email}
                          onChange={e => setWaitlistForm(f => ({ ...f, email: e.target.value }))}
                          className="h-9 text-sm"
                        />
                        <div className="flex gap-2">
                          <Button
                            type="button"
                            size="sm"
                            className="flex-1 h-8 text-xs gap-1"
                            disabled={!waitlistForm.name.trim() || waitlistSaving}
                            onClick={async () => {
                              if (!salon) return;
                              setWaitlistSaving(true);
                              await (supabase as any).from('waitlist').insert({
                                user_id: salon.user_id,
                                client_name: waitlistForm.name.trim(),
                                client_phone: waitlistForm.phone.trim() || null,
                                client_email: waitlistForm.email.trim() || null,
                                service_id: selectedService?.id || null,
                                preferred_date: selectedDate ? selectedDate.toISOString().split('T')[0] : null,
                                status: 'waiting',
                              });
                              setWaitlistSaving(false);
                              setWaitlistSent(true);
                              setShowWaitlistForm(false);
                            }}
                          >
                            <Bell className="w-3 h-3" />
                            {waitlistSaving ? 'Guardando...' : 'Avisar cuando haya hueco'}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-8 text-xs"
                            onClick={() => setShowWaitlistForm(false)}
                          >
                            Cancelar
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-4 gap-2">
                    {slots.map(slot => (
                      <Button
                        key={slot}
                        type="button"
                        size="sm"
                        variant={selectedSlot === slot ? 'default' : 'outline'}
                        onClick={() => setSelectedSlot(slot)}
                        className="text-sm"
                      >
                        {slot}
                      </Button>
                    ))}
                  </div>
                )}
              </div>

              <Button
                className="w-full"
                disabled={!selectedSlot}
                onClick={() => setStep(3)}
              >
                Continuar <ChevronRight className="w-4 h-4 ml-1" />
              </Button>
            </CardContent>
          </Card>
        )}

        {/* ── PASO 3: Datos del cliente ── */}
        {step === 3 && (
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="icon" className="w-8 h-8" onClick={() => setStep(2)}>
                  <ChevronLeft className="w-4 h-4" />
                </Button>
                <div>
                  <CardTitle className="text-lg">Tus datos</CardTitle>
                  <CardDescription>
                    {selectedService?.name} · {selectedDate.toLocaleDateString('es-ES',{weekday:'short',day:'numeric',month:'short'})} · {selectedSlot}
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="relative">
                  <Label>Teléfono (WhatsApp) *</Label>
                  <Input type="tel" placeholder="+34 600 000 000" value={form.client_phone}
                    onChange={e => handlePhoneChange(e.target.value)}
                    onBlur={() => setTimeout(() => setShowSuggestions(false), 200)}
                    required />
                  {showSuggestions && clientSuggestions.length > 0 && (
                    <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg">
                      {clientSuggestions.map((c, i) => (
                        <button key={i} type="button" onMouseDown={() => applySuggestion(c)}
                          className="w-full text-left px-4 py-2 hover:bg-primary/10 text-sm first:rounded-t-lg last:rounded-b-lg">
                          <span className="font-medium">{c.name}</span>
                          {c.email && <span className="text-muted-foreground ml-2 text-xs">{c.email}</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div>
                  <Label>Nombre completo *</Label>
                  <Input placeholder="Ana García" value={form.client_name}
                    onChange={e => setForm({...form, client_name: e.target.value})} required />
                </div>
                <div>
                  <Label>Email</Label>
                  <Input type="email" placeholder="ana@email.com" value={form.client_email}
                    onChange={e => setForm({...form, client_email: e.target.value})} />
                </div>
                <div>
                  <Label>Notas (opcional)</Label>
                  <Textarea placeholder="¿Algo que debamos saber? Color preferido, alergias..." rows={2}
                    value={form.notes} onChange={e => setForm({...form, notes: e.target.value})} />
                </div>

                {/* Resumen */}
                <div className="bg-muted rounded-xl p-4 space-y-1.5 text-sm">
                  <p className="font-semibold mb-2">Resumen de tu cita</p>
                  <div className="flex flex-wrap gap-1 mb-1">
                    {[selectedService!, ...extraServices].map(s => (
                      <span key={s.id} className="bg-primary/10 text-primary text-xs font-medium px-2 py-0.5 rounded-full">💅 {s.name}</span>
                    ))}
                  </div>
                  <p>📅 {selectedDate.toLocaleDateString('es-ES',{weekday:'long',day:'numeric',month:'long'})}</p>
                  <p>🕐 {selectedSlot} ({totalDuration} min)</p>
                  {totalPrice > 0 && <p>💰 Total: <strong>€{totalPrice}</strong></p>}
                </div>

                <Button type="submit" className="w-full" size="lg" disabled={isLoading}>
                  {isLoading ? 'Preparando reserva...' :
                    totalPrice > 0
                      ? '💳 Guardar tarjeta y confirmar cita (gratis)'
                      : '✅ Solicitar cita'}
                </Button>
                {totalPrice > 0 && (
                  <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-900 space-y-1">
                    <p className="font-semibold">ℹ️ Política de cancelación</p>
                    <p>La reserva es <strong>completamente gratuita</strong>. Solo guardamos tu tarjeta para proteger el hueco.</p>
                    <p>Si cancelas <strong>con menos de 24 h de antelación</strong> o no acudes, se cobrará el <strong>50% del total (€{(totalPrice * 0.5).toFixed(2)})</strong>.</p>
                  </div>
                )}
                <p className="text-xs text-muted-foreground text-center">
                  Validación segura con Stripe 🔒 — no se realiza ningún cargo ahora
                </p>
              </form>
            </CardContent>
          </Card>
        )}

        <p className="text-center text-xs text-muted-foreground pb-4">
          Reservas gestionadas por <span className="font-semibold">NAIQO</span>
        </p>
      </div>
    </div>
  );
};

export default PublicBooking;
