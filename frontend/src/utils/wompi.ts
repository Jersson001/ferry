/**
 * Wompi Web Checkout — integración SPA oficial
 * Docs: https://docs.wompi.co/docs/colombia/widget-checkout-web
 *
 * El script https://checkout.wompi.co/widget.js se carga una sola vez en
 * index.html y expone la clase global WidgetCheckout.  Aquí sólo se
 * instancia y se abre el checkout; no se inyecta ningún <script> en runtime.
 */

// ─── TypeScript — tipos globales de WidgetCheckout ───────────────────────────
declare global {
  interface Window {
    WidgetCheckout: new (options: WompiWidgetOptions) => WompiWidgetInstance;
  }
}

interface WompiWidgetOptions {
  currency:      string;
  amountInCents: number;
  reference:     string;
  publicKey:     string;
  redirectUrl?:  string;
  signature?:    { integrity: string };
}

interface WompiWidgetResult {
  transaction: {
    id:             string;
    status:         'APPROVED' | 'DECLINED' | 'VOIDED' | 'ERROR' | 'PENDING';
    reference:      string;
    amount_in_cents: number;
  };
}

interface WompiWidgetInstance {
  open(callback: (result: WompiWidgetResult) => void): void;
}

// ─── Claves ───────────────────────────────────────────────────────────────────
export const WOMPI_PUBLIC_KEY    = import.meta.env.VITE_WOMPI_PUBLIC_KEY || '';
const LS_KEY = 'ferry_wompi_ctx';

// ─── Contexto persistente (respaldo por si el callback no llega) ─────────────
export interface WompiCtx {
  quoteId:   string;
  requestId: string;
  amount:    number;
}

export const saveWompiCtx  = (ctx: WompiCtx) =>
  localStorage.setItem(LS_KEY, JSON.stringify(ctx));

export const loadWompiCtx  = (): WompiCtx | null => {
  try { return JSON.parse(localStorage.getItem(LS_KEY) ?? 'null'); } catch { return null; }
};

export const clearWompiCtx = () => localStorage.removeItem(LS_KEY);

// ─── ¿La cuenta de Wompi ya puede cobrar? ─────────────────────────────────────
/**
 * Pregunta a Wompi si el comercio de la llave pública está activo y tiene medios de pago.
 * Mientras Wompi no active la cuenta, Ferry esconde Nequi y tarjeta y cobra por transferencia;
 * cuando la active, vuelven a aparecer solos, sin desplegar nada. Se consulta una vez por visita.
 * Si la consulta falla (sin internet, Wompi caído) se asume que sí, para no esconder pagos por error.
 */
export const MENSAJE_WOMPI_INACTIVO =
  'Los pagos con Nequi y tarjeta estarán disponibles muy pronto. Por ahora puedes pagar por transferencia.';

let estadoWompi: Promise<boolean> | null = null;
export const wompiDisponible = (): Promise<boolean> => {
  if (!WOMPI_PUBLIC_KEY) return Promise.resolve(false);
  estadoWompi ??= (async () => {
    try {
      const base = WOMPI_PUBLIC_KEY.startsWith('pub_prod_') ? 'https://production.wompi.co/v1' : 'https://sandbox.wompi.co/v1';
      const res = await fetch(`${base}/merchants/${WOMPI_PUBLIC_KEY}`);
      if (!res.ok) return true;
      const comercio = (await res.json())?.data;
      const medios = Array.isArray(comercio?.accepted_payment_methods) ? comercio.accepted_payment_methods.length : 1;
      return comercio?.active !== false && medios > 0;
    } catch {
      return true;
    }
  })();
  return estadoWompi;
};

// ─── Abrir checkout con WidgetCheckout (clase global de widget.js) ────────────
/**
 * Abre el overlay de pago de Wompi usando la clase global WidgetCheckout que
 * expone el script cargado en index.html.
 *
 * @param params   - datos del pago
 * @param onResult - callback que recibe el resultado cuando el usuario
 *                   termina o cierra el overlay
 */
export const openWompiCheckout = async (
  params: {
    quoteId:       string;
    requestId:     string;
    amountInCents: number;
    reference:     string;
    signature:     string;
    currency?:     string;
    // A dónde vuelve el navegador al terminar, si Wompi sale de la página (pasa en el celular).
    // Wompi le agrega ?id=<transacción>. Sin esto, el pago se aprueba pero Ferry no se entera.
    redirectUrl?:  string;
  },
  onResult: (result: WompiWidgetResult) => void,
): Promise<void> => {
  const { quoteId, requestId, amountInCents, reference, signature, currency = 'COP', redirectUrl } = params;

  // Planes, publicaciones y contactos también pagan por aquí: con la cuenta sin activar, un aviso claro
  // en lugar del error de Wompi.
  if (!(await wompiDisponible())) throw new Error(MENSAJE_WOMPI_INACTIVO);

  // Guardar contexto como respaldo en caso de refresco o cierre inesperado
  saveWompiCtx({ quoteId, requestId, amount: amountInCents / 100 });

  const checkout = new window.WidgetCheckout({
    currency,
    amountInCents,
    reference,
    publicKey: WOMPI_PUBLIC_KEY,
    signature: { integrity: signature },
    ...(redirectUrl ? { redirectUrl } : {}),
  });

  checkout.open(onResult);
};

// ─── Leer resultado de redirect (respaldo para refresco de página) ────────────
export interface WompiRedirectResult {
  transactionId: string;
  status:        'APPROVED' | 'DECLINED' | 'VOIDED' | 'ERROR' | 'PENDING';
  reference:     string;
  amountInCents: number;
  valid:         boolean;
  ctx:           WompiCtx | null;
}

export const checkWompiRedirect = async (): Promise<WompiRedirectResult | null> => {
  const p             = new URLSearchParams(window.location.search);
  const transactionId = p.get('id');
  const status        = p.get('status');

  if (!transactionId || !status) return null;

  window.history.replaceState({}, '', window.location.pathname + window.location.hash);

  const reference     = p.get('reference')              ?? '';
  const amountInCents = parseInt(p.get('amount_in_cents') ?? '0', 10);
  // La validación real ocurre en el backend, no necesitamos el secreto aquí
  const valid = true;

  const ctx = loadWompiCtx();
  clearWompiCtx();

  return {
    transactionId,
    status: status as WompiRedirectResult['status'],
    reference,
    amountInCents,
    valid,
    ctx,
  };
};
