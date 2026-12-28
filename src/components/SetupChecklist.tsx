import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { CheckCircle2, Circle, X, ExternalLink } from 'lucide-react';

interface Step {
  key: string;
  label: string;
  hint: string;
  done: boolean;
  action: () => void;
  actionLabel: string;
}

const dismissKey = (userId: string) => `naiqo_setup_checklist_dismissed_${userId}`;

/**
 * Lista de "Primeros pasos" para salones nuevos. Se calcula a partir de los datos
 * reales (no guarda estado propio) y desaparece sola al completarse o al cerrarla.
 */
export default function SetupChecklist({ userId }: { userId: string }) {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [hidden, setHidden] = useState(() => {
    try { return localStorage.getItem(dismissKey(userId)) === '1'; } catch { return false; }
  });
  const [state, setState] = useState({
    salonId: '' as string,
    slug: null as string | null,
    hasSchedule: false,
    services: 0,
    employees: 0,
  });

  useEffect(() => {
    if (hidden) return;
    let cancelled = false;
    (async () => {
      const { data: salon } = await supabase
        .from('salons')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();
      if (!salon || cancelled) { setLoading(false); return; }
      const s = salon as any;

      const [{ count: svc }, { count: emp }] = await Promise.all([
        supabase.from('services').select('id', { count: 'exact', head: true }).eq('user_id', userId).eq('active', true),
        supabase.from('employees').select('id', { count: 'exact', head: true }).eq('user_id', userId),
      ]);
      if (cancelled) return;

      const schedules = s.day_schedules && typeof s.day_schedules === 'object' ? Object.keys(s.day_schedules) : [];
      setState({
        salonId: s.id,
        slug: s.booking_slug || null,
        hasSchedule: schedules.length > 0,
        services: svc || 0,
        employees: emp || 0,
      });
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [userId, hidden]);

  if (hidden || loading || !state.salonId) return null;

  const bookingPath = `/reservar/${state.slug || state.salonId}`;

  const steps: Step[] = [
    {
      key: 'services',
      label: 'Revisa tus servicios y precios',
      hint: 'Es lo que verán tus clientas al reservar. Añade los que falten y corrige duración y precio.',
      done: state.services > 0,
      action: () => navigate('/servicios'),
      actionLabel: 'Ir a Servicios',
    },
    {
      key: 'schedule',
      label: 'Configura tu horario',
      hint: 'Los días y horas en que atiendes. Sin esto no aparecen huecos para reservar.',
      done: state.hasSchedule,
      action: () => navigate('/account'),
      actionLabel: 'Ir a Mi cuenta',
    },
    {
      key: 'team',
      label: 'Añade a tu equipo',
      hint: 'Las técnicas que trabajan en el salón, con sus días y horarios.',
      done: state.employees > 0,
      action: () => navigate('/equipo'),
      actionLabel: 'Ir a Equipo',
    },
    {
      key: 'link',
      label: 'Personaliza y prueba tu enlace de reservas',
      hint: 'Elige un nombre corto para tu enlace en Mi cuenta y haz una reserva de prueba tú misma. Se pedirá la tarjeta la primera vez, para la política de cancelación.',
      done: Boolean(state.slug),
      action: () => window.open(bookingPath, '_blank'),
      actionLabel: 'Abrir mi página de reservas',
    },
  ];

  const completed = steps.filter(s => s.done).length;
  if (completed === steps.length) return null;

  const dismiss = () => {
    try { localStorage.setItem(dismissKey(userId), '1'); } catch { /* ignore */ }
    setHidden(true);
  };

  return (
    <Card className="border-primary/30">
      <CardContent className="py-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-bold">Primeros pasos</h2>
            <p className="text-xs text-muted-foreground">{completed} de {steps.length} completados</p>
          </div>
          <button onClick={dismiss} aria-label="Ocultar primeros pasos" className="text-muted-foreground hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>

        <ul className="space-y-3">
          {steps.map(step => (
            <li key={step.key} className="flex items-start gap-3">
              {step.done
                ? <CheckCircle2 className="h-5 w-5 text-green-500 shrink-0 mt-0.5" />
                : <Circle className="h-5 w-5 text-muted-foreground shrink-0 mt-0.5" />}
              <div className="min-w-0 flex-1">
                <p className={`text-sm font-medium ${step.done ? 'line-through text-muted-foreground' : ''}`}>{step.label}</p>
                {!step.done && (
                  <>
                    <p className="text-xs text-muted-foreground mt-0.5">{step.hint}</p>
                    <Button size="sm" variant="outline" className="mt-2 h-8 text-xs gap-1.5" onClick={step.action}>
                      {step.actionLabel}
                      {step.key === 'link' && <ExternalLink className="h-3 w-3" />}
                    </Button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
