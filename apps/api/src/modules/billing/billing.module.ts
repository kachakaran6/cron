import { Module } from '@nestjs/common';
import { BillingService } from './billing.service';
import { BillingController } from './billing.controller';
import { GumroadWebhookController } from './gumroad-webhook.controller';
import { YoupiWebhookController } from './youpi-webhook.controller';
import { EntitlementsModule } from '../entitlements/entitlements.module';

@Module({
  imports: [EntitlementsModule],
  controllers: [BillingController, GumroadWebhookController, YoupiWebhookController],
  providers: [BillingService],
  exports: [BillingService],
})
export class BillingModule {}
