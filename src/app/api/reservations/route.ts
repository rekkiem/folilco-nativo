import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { crearPreferenciaPago, isMercadoPagoConfigured } from "@/lib/mercadopago";
import { reservaLimiter, getClientIP } from "@/lib/rate-limit";
import { calcularPrecio, validarCapacidad } from "@/lib/pricing";
import { isSupabaseConfigured, allowDemoMode } from "@/lib/env";
import { z } from "zod";
import { parseISO, isBefore } from "date-fns";
import { randomUUID } from "crypto";
import { logger } from "@/lib/logger";

const schema = z.object({
  producto_id: z.string().uuid(),
  fecha_inicio: z.string().regex(/^\\d{4}-\\d{2}-\\d{2}$/),
  fecha_fin: z.string().regex(/^\\d{4}-\\d{2}-\\d{2}$/),
  cantidad_personas: z.number().int().min(1).max(20),
  huesped_nombre: z.string().min(3).max(100),
  huesped_email: z.string().email(),
  huesped_telefono: z.string().min(8).max(20),
  huesped_rut: z.string().optional(),
  huesped_nota: z.string().max(500).optional(),
  extras: z
    .array(
      z.object({
        producto_id: z.string().uuid(),
        cantidad: z.number().int().min(1).max(50),
      })
    )
    .optional(),
});
