import type { PaidPlanId } from './plans';

export type PaymentGateway = 'gumroad' | 'youpi';

export type YoupiPaymentStatus = 'pending' | 'completed' | 'failed' | 'expired';

export interface YoupiCreateSessionRequest {
  planId: PaidPlanId;
}

export interface YoupiCreateSessionResponse {
  sessionId: string;
  checkoutUrl: string;
  upiIntentUrl?: string;
  qrCodeUrl?: string;
  qrData?: string;
  amount: number;
  currency: string;
  planId: PaidPlanId;
  expiresAt?: string;
}

export interface YoupiPaymentStatusResponse {
  sessionId: string;
  status: YoupiPaymentStatus;
  planId?: PaidPlanId;
  paidAt?: string;
}
