import type { MyManualPayment } from './bookingService';
import { supabase } from '../lib/supabase';
import { photoUrl } from './paddlePhotos';
import type { PaddleProduct, StockStatus } from '../types/paddle';

// Row shape of public.paddle_products.
export interface PaddleRow {
  family_id?: string | null;
  model_name?: string;
  color_name?: string;
  color_hex?: string;
  default_color?: boolean;
  model_price?: number | string;
  price_override?: number | string | null;
  id: string;
  slug: string;
  name: string;
  series: string | null;
  tagline: string | null;
  short_description: string | null;
  description: string | null;
  price_php: number | string | null;
  stock_quantity: number;
  visible: boolean;
  featured: boolean;
  specifications: Record<string, string> | null;
  theme_color: Record<string, string> | null;
  image_url: string | null;
  photo_id?: string | null;
  archived_at: string | null;
}

export const LOW_STOCK_THRESHOLD = 4;

export function stockStatusOf(visible: boolean, stock: number): StockStatus {
  if (!visible) return 'HIDDEN';
  if (stock <= 0) return 'SOLD_OUT';
  return stock <= LOW_STOCK_THRESHOLD ? 'LOW_STOCK' : 'IN_STOCK';
}

export function mapPaddle(row: PaddleRow): PaddleProduct {
  const spec = row.specifications ?? {};
  const theme = row.theme_color ?? {};
  return {
    id: row.id,
    slug: row.slug,
    color: row.family_id ? {
      familyId: row.family_id, model: row.model_name ?? row.name, name: row.color_name ?? '',
      hex: row.color_hex ?? '#888888', preferred: !!row.default_color,
      basePrice: Number(row.model_price), override: row.price_override == null ? null : Number(row.price_override),
    } : undefined,
    name: row.name,
    series: row.series ?? '',
    tagline: row.tagline ?? '',
    shortDescription: row.short_description ?? '',
    description: row.description ?? '',
    pricePHP: row.price_php === null ? null : Number(row.price_php),
    stockQuantity: row.stock_quantity,
    stockStatus: stockStatusOf(row.visible, row.stock_quantity),
    visible: row.visible,
    featured: row.featured,
    specifications: {
      weight: spec.weight ?? '', surface: spec.surface ?? '', core: spec.core ?? '',
      gripSize: spec.gripSize ?? '', shape: spec.shape ?? '', coreThickness: spec.coreThickness ?? '',
      balancePoint: spec.balancePoint ?? '', playStyle: spec.playStyle ?? '',
    },
    themeColor: {
      face: theme.face ?? '#0A1120', bezel: theme.bezel ?? '#84CC16', accent: theme.accent ?? '#A3E635',
    },
    photoId: row.photo_id,
    imageUrl: row.photo_id ? photoUrl(row.photo_id, 'detail') : row.image_url,
    thumbnailUrl: row.photo_id ? photoUrl(row.photo_id, 'thumb') : undefined,
    archivedAt: row.archived_at,
  };
}

// Public catalog: RLS returns only published products.
export async function fetchPublicPaddles(): Promise<PaddleProduct[]> {
  if (!supabase) return [];
  // Return stock from expired, unpaid pickup orders before showing availability.
  await supabase.rpc('release_expired_paddle_orders');
  const { data, error } = await supabase.from('paddle_products').select('*')
    .eq('visible', true).order('featured', { ascending: false }).order('name');
  if (error) throw new Error(error.message);
  return (data as PaddleRow[]).map(mapPaddle);
}

export interface PaddleOrderResult {
  id: string;
  reference_code: string;
  quantity: number;
  unit_price_php: number | string;
  total_price_php: number | string;
  order_status: string;
  payment_status: string;
  product_name: string;
  customer_name: string;
  customer_phone: string | null;
  customer_email: string | null;
  created_at: string;
  expires_at: string | null;
}

// Stock is committed atomically by the server; price comes from the database.
export async function createPaddleOrder(input: {
  productId: string; quantity: number; name: string; phone: string; note?: string;
}): Promise<PaddleOrderResult> {
  if (!supabase) throw new Error('Ordering is not configured yet.');
  const { data, error } = await supabase.rpc('create_paddle_order', {
    p_product_id: input.productId, p_quantity: input.quantity,
    p_customer_name: input.name, p_customer_phone: input.phone, p_customer_note: input.note ?? null,
  });
  if (error) throw new Error(error.message);
  return data as PaddleOrderResult;
}

export async function createQrPaddleOrder(input: {
  productId: string; quantity: number; name: string; phone: string; note?: string;
  accountId: string; requestId: string;
}): Promise<MyManualPayment> {
  if (!supabase) throw new Error('Ordering is not configured yet.');
  const { data, error } = await supabase.rpc('create_qr_paddle_order', {
    p_product_id: input.productId, p_quantity: input.quantity,
    p_customer_name: input.name, p_customer_phone: input.phone, p_customer_note: input.note ?? null,
    p_qr_account_id: input.accountId, p_request_id: input.requestId,
  });
  if (error) throw new Error(error.message);
  return data as MyManualPayment;
}

export interface MyPaddleOrder {
  qr_request_id: string | null;
  id: string;
  reference_code: string;
  quantity: number;
  total_price_php: number | string;
  order_status: string;
  payment_status: string;
  created_at: string;
  expires_at: string | null;
  cancelled_reason: string | null;
  purchased_name: string | null;
  paddle_products: { name: string } | null;
}

// Filter explicitly: owners can read every row through RLS.
export async function fetchMyPaddleOrders(userId: string): Promise<MyPaddleOrder[]> {
  if (!supabase) return [];
  await supabase.rpc('release_expired_paddle_orders'); // so lapsed orders show as expired
  const { data, error } = await supabase.from('paddle_orders')
    .select('id, qr_request_id, reference_code, quantity, total_price_php, order_status, payment_status, created_at, expires_at, cancelled_reason, purchased_name, paddle_products(name)')
    .eq('customer_user_id', userId)
    .order('created_at', { ascending: false }).limit(50);
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as MyPaddleOrder[];
}
