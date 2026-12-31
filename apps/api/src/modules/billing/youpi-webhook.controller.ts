import { Controller, Post, Req, Headers, Body, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { BillingService } from './billing.service';

@ApiTags('Billing & YouPI-PG')
@Controller('webhooks/youpi')
export class YoupiWebhookController {
  constructor(private readonly billingService: BillingService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Ingest signed inbound YouPI-PG webhooks' })
  async handleWebhook(
    @Req() req: any,
    @Body() body: any,
    @Headers('x-gateway-event') event?: string,
    @Headers('x-gateway-signature') signature?: string,
    @Headers('x-gateway-signature-v2') signatureV2?: string,
    @Headers('x-gateway-delivery-id') deliveryId?: string,
    @Headers('x-gateway-timestamp') timestamp?: string,
  ) {
    const rawBody =
      typeof req.rawBody === 'string'
        ? req.rawBody
        : Buffer.isBuffer(req.rawBody)
          ? req.rawBody.toString('utf8')
          : undefined;

    return this.billingService.handleYoupiWebhook(body, rawBody, {
      event,
      signature,
      signatureV2,
      deliveryId,
      timestamp,
    });
  }
}
