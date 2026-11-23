import { useNavigate } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Check } from "lucide-react";

const features = [
  "Agenda online ilimitada",
  "Recordatorios automáticos por WhatsApp",
  "Historial completo de cada clienta",
  "Dashboard y métricas en tiempo real",
  "Gestión de equipo y técnicas",
  "Asistente IA por WhatsApp para clientas",
  "Diagnóstico visual de uñas con IA",
  "Soporte prioritario",
];

export const PricingSection = () => {
  const navigate = useNavigate();

  return (
    <section id="pricing" className="py-16 md:py-20 bg-white">
      <div className="container mx-auto px-4">
        <div className="text-center mb-10 md:mb-12">
          <Badge variant="outline" className="mb-4 text-primary border-primary/30 bg-primary/5">
            Precios
          </Badge>
          <h2 className="text-2xl sm:text-3xl md:text-4xl font-bold text-foreground mb-4">
            Un plan. Sin sorpresas.
          </h2>
          <p className="text-lg md:text-xl text-muted-foreground">
            Todo incluido desde el primer día · Sin límite de citas · Sin límite de clientas
          </p>
        </div>

        <div className="flex justify-center">
          <Card className="relative overflow-hidden border-2 border-primary shadow-xl max-w-sm w-full">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-primary" />

            <div className="absolute -top-px left-1/2 -translate-x-1/2">
              <Badge className="rounded-t-none rounded-b-lg bg-yellow-400 text-yellow-900 font-bold px-4 py-1 text-xs tracking-wide">
                PRECIO BETA · PLAZAS LIMITADAS
              </Badge>
            </div>

            <CardHeader className="text-center pb-4 pt-8">
              <CardTitle className="text-xl font-bold mb-1">Todo incluido</CardTitle>
              <p className="text-sm text-muted-foreground mb-4">Sin permanencia · Cancela cuando quieras</p>

              <div className="mt-2">
                <span className="text-5xl font-extrabold text-primary">29€</span>
                <span className="text-muted-foreground">/mes</span>
                <p className="text-xs text-muted-foreground mt-1">
                  Luego <span className="line-through">39€/mes</span> · Precio beta garantizado de por vida
                </p>
              </div>
            </CardHeader>

            <CardContent className="space-y-4">
              <ul className="space-y-2.5">
                {features.map((feature, i) => (
                  <li key={i} className="flex items-start gap-2 text-sm">
                    <Check className="w-4 h-4 text-green-500 flex-shrink-0 mt-0.5" />
                    <span className="text-muted-foreground">{feature}</span>
                  </li>
                ))}
              </ul>

              <Button
                className="w-full bg-gradient-primary text-white hover:shadow-brand mt-2"
                onClick={() => navigate("/register")}
              >
                Empezar ahora — 7 días gratis
              </Button>

              <p className="text-center text-xs text-muted-foreground">
                Sin tarjeta de crédito · El precio beta se mantiene para siempre
              </p>
            </CardContent>
          </Card>
        </div>
      </div>
    </section>
  );
};
