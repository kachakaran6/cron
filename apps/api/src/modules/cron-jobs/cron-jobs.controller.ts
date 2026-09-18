import { Controller, Get, Post, Patch, Delete, Body, Param, Query, UseGuards, Req } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiSecurity, ApiQuery } from '@nestjs/swagger';
import { CombinedAuthGuard } from '../../common/guards/combined-auth.guard';
import { CronJobsService } from './cron-jobs.service';
import { CreateCronJobDto } from './dto/create-cron-job.dto';
import { UpdateCronJobDto } from './dto/update-cron-job.dto';

@ApiTags('Cron Jobs')
@ApiSecurity('dashboard-jwt')
@ApiSecurity('api-key')
@UseGuards(CombinedAuthGuard)
@Controller('jobs')
export class CronJobsController {
  constructor(private readonly cronJobsService: CronJobsService) {}

  @Post()
  @ApiOperation({ summary: 'Create and activate a new cron job' })
  @ApiResponse({ status: 201, description: 'Job created and scheduled successfully' })
  async create(@Req() req: any, @Body() dto: CreateCronJobDto) {
    return this.cronJobsService.createJob(req.organizationId, req.userId, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List all cron jobs for the organization' })
  async list(@Req() req: any) {
    return this.cronJobsService.listJobs(req.organizationId, req.userId);
  }

  @Get('overview-stats')
  @ApiOperation({ summary: 'Get real-time overview metrics and stats for the organization' })
  async getOverviewStats(@Req() req: any) {
    return this.cronJobsService.getOverviewStats(req.organizationId, req.userId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get details for a specific cron job' })
  async getOne(@Req() req: any, @Param('id') id: string) {
    return this.cronJobsService.getJobById(id, req.organizationId, req.userId);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update an existing cron job' })
  async update(@Req() req: any, @Param('id') id: string, @Body() dto: UpdateCronJobDto) {
    return this.cronJobsService.updateJob(id, req.organizationId, req.userId, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a cron job' })
  async delete(@Req() req: any, @Param('id') id: string) {
    return this.cronJobsService.deleteJob(id, req.organizationId, req.userId);
  }

  @Get(':id/runs')
  @ApiOperation({ summary: 'Get execution history logs for a specific cron job' })
  @ApiQuery({ name: 'limit', required: false, example: 50 })
  async getRuns(@Req() req: any, @Param('id') id: string, @Query('limit') limit = 50) {
    return this.cronJobsService.getJobRuns(id, req.organizationId, req.userId, Number(limit));
  }

  @Post(':id/execute')
  @ApiOperation({ summary: 'Trigger immediate execution of a job (Run Now)' })
  async executeNow(@Req() req: any, @Param('id') id: string) {
    return this.cronJobsService.triggerImmediateRun(id, req.organizationId, req.userId);
  }

  @Post(':id/trigger')
  @ApiOperation({ summary: 'Trigger immediate execution alias' })
  async triggerNow(@Req() req: any, @Param('id') id: string) {
    return this.cronJobsService.triggerImmediateRun(id, req.organizationId, req.userId);
  }
}
