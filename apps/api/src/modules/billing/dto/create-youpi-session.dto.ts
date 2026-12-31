import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString } from 'class-validator';

export class CreateYoupiSessionDto {
  @ApiProperty({
    enum: ['pro', 'annual'],
    example: 'pro',
    description: 'Target paid plan to purchase via YouPI-PG',
  })
  @IsIn(['pro', 'annual'])
  planId!: 'pro' | 'annual';

  @ApiPropertyOptional({
    example: 'http://localhost:5173/billing?youpi=return',
    description: 'Optional return URL after YouPI-PG checkout completes',
  })
  @IsOptional()
  @IsString()
  returnUrl?: string;

  @ApiPropertyOptional({
    enum: ['UPI', 'MANUAL_UPI'],
    default: 'UPI',
    description: 'YouPI-PG payment method (UPI or MANUAL_UPI)',
  })
  @IsOptional()
  @IsIn(['UPI', 'MANUAL_UPI'])
  method?: 'UPI' | 'MANUAL_UPI';
}
