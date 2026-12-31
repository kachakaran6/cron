import { Controller, Get, Post, Body, UseGuards, Req, Query, Param } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiSecurity } from '@nestjs/swagger';
import { CombinedAuthGuard } from '../../common/guards/combined-auth.guard';
import { AdminGuard } from '../../common/guards/admin.guard';
import { BillingService } from './billing.service';
import { VerifyLicenseDto } from './dto/verify-license.dto';
import { UpdateGumroadConfigDto } from './dto/update-config.dto';
import { CreateYoupiSessionDto } from './dto/create-youpi-session.dto';

@ApiTags('Billing & Gumroad')
@Controller()
export class BillingController {
  constructor(private readonly billingService: BillingService) {}

  // ── Public Pricing Tiers & Gateway Config ──────────────────────────────────

  @Get('gumroad/tiers')
  @ApiOperation({ summary: 'Get public pricing tiers, checkout URLs, and gateway availability' })
  async getTiers(@Query('email') email?: string) {
    return this.billingService.getTiers(email);
  }

  @Get('billing/config')
  @ApiOperation({ summary: 'Get enabled payment gateways and billing configuration' })
  async getBillingConfig() {
    return this.billingService.getBillingConfig();
  }

  // ── Authenticated User Subscription ────────────────────────────────────────

  @Get('user/subscription')
  @ApiSecurity('dashboard-jwt')
  @UseGuards(CombinedAuthGuard)
  @ApiOperation({ summary: 'Get current user subscription state and plan' })
  async getSubscription(@Req() req: any) {
    return this.billingService.getUserSubscription(req.userId, req.organizationId);
  }

  @Post('user/subscription/verify-license')
  @ApiSecurity('dashboard-jwt')
  @UseGuards(CombinedAuthGuard)
  @ApiOperation({ summary: 'Verify Gumroad license key and activate Pro tier' })
  async verifyLicense(@Req() req: any, @Body() dto: VerifyLicenseDto) {
    return this.billingService.verifyAndActivateLicense(req.userId, req.organizationId, dto.licenseKey);
  }

  @Post('user/subscription/sync')
  @ApiSecurity('dashboard-jwt')
  @UseGuards(CombinedAuthGuard)
  @ApiOperation({ summary: 'Re-sync current subscription with Gumroad API' })
  async syncSubscription(@Req() req: any) {
    return this.billingService.syncSubscription(req.userId, req.organizationId);
  }

  // ── YouPI-PG UPI Payment Gateway ───────────────────────────────────────────

  @Post('billing/youpi/session')
  @ApiSecurity('dashboard-jwt')
  @UseGuards(CombinedAuthGuard)
  @ApiOperation({ summary: 'Create a YouPI-PG payment session for Pro or Annual plan' })
  async createYoupiSession(@Req() req: any, @Body() dto: CreateYoupiSessionDto) {
    return this.billingService.createYoupiSession(req.userId, req.organizationId, dto);
  }

  @Get('billing/youpi/status/:paymentId')
  @ApiSecurity('dashboard-jwt')
  @UseGuards(CombinedAuthGuard)
  @ApiOperation({ summary: 'Check YouPI-PG payment status and activate plan on completion' })
  async getYoupiPaymentStatus(@Req() req: any, @Param('paymentId') paymentId: string) {
    return this.billingService.getYoupiPaymentStatus(req.userId, req.organizationId, paymentId);
  }

  // ── Admin Gumroad Management ───────────────────────────────────────────────

  @Get('admin/gumroad')
  @ApiSecurity('dashboard-jwt')
  @UseGuards(CombinedAuthGuard, AdminGuard)
  @ApiOperation({ summary: 'Get Gumroad admin metrics, audit logs, and settings' })
  async getAdminData() {
    return this.billingService.getAdminData();
  }

  @Post('admin/gumroad/config')
  @ApiSecurity('dashboard-jwt')
  @UseGuards(CombinedAuthGuard, AdminGuard)
  @ApiOperation({ summary: 'Update Gumroad configuration dynamically' })
  async updateConfig(@Body() dto: UpdateGumroadConfigDto) {
    return this.billingService.updateConfig(dto);
  }
}
