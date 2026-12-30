export type StockStatus = 'IN_STOCK' | 'LOW_STOCK' | 'SOLD_OUT' | 'HIDDEN';

export type OrderStatus = 'Pending' | 'Confirmed' | 'Ready for Pickup' | 'Completed' | 'Cancelled';

export type PaymentStatus = 'Pending' | 'Paid' | 'Failed' | 'Refunded';


export interface PaddleSpecification {
  weight: string;
  surface: string;
  core: string;
  gripSize: string;
  shape: string;
  coreThickness: string;
  balancePoint?: string;
  playStyle: string;
}

export interface PaddleProduct {
  color?: {
    familyId?: string;
    model: string;
    name: string;
    hex: string;
    preferred: boolean;
    basePrice: number;
    override: number | null;
    linkId?: string;
  };
  id: string;
  slug: string;
  name: string;
  series: string;
  tagline: string;
  shortDescription: string;
  description: string;
  pricePHP: number | null; // null = unpriced draft (cannot be published)
  stockQuantity: number;
  stockStatus: StockStatus;
  visible: boolean;
  featured: boolean;
  specifications: PaddleSpecification;
  themeColor: {
    face: string;
    bezel: string;
    accent: string;
  };
  imageUrl?: string | null;
  photoId?: string | null;
  thumbnailUrl?: string;
  archivedAt?: string | null;
}

export interface PaddleOrderCustomer {
  fullName: string;
  mobile: string;
  email: string;
  notes?: string;
}

export interface PaddleOrder {
  isQr: boolean;
  paymentCode?: string;
  id: string;
  orderCode: string; // PT-PDL-XXXXX
  productId: string;
  productName: string;
  productSeries: string;
  quantity: number;
  unitPricePHP: number;
  totalPricePHP: number;
  customer: PaddleOrderCustomer;
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMethod: string | null; // ledger method once paid (see PAYMENT_METHOD_LABELS)
  fulfillmentType: 'VENUE_PICKUP';
  pickupLocation: string;
  expiresAt: string | null; // pickup deadline for unpaid online orders
  cancelledReason: 'expired' | 'owner' | null;
  createdAt: string;
}
