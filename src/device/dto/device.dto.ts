import { StringUtil } from '../../common/utils/string.util.js';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Matches,
  ValidateNested,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

// Standard base64 of 32 bytes (44 chars) / 64 bytes (88 chars). The exact bytes are checked again in the service.
const KEY = /^[A-Za-z0-9+/]{43}=$/;
const SIGNATURE = /^[A-Za-z0-9+/]{86}==$/;

export class PrekeyDto {
  @IsString()
  @Matches(/^[0-9a-f]{32}$/)
  id: string;

  @IsString()
  @Matches(KEY)
  pub: string;
}

/** The signed public description of a device, exactly as the apps build it (shared/e2ee.ts). */
export class BundleDto {
  @IsString()
  @Matches(KEY)
  phoneId: string;

  @IsString()
  @Matches(KEY)
  signPub: string;

  @IsString()
  @Matches(KEY)
  boxPub: string;

  @ValidateNested()
  @Type(() => PrekeyDto)
  prekey: PrekeyDto;

  @IsString()
  @Matches(SIGNATURE)
  sig: string;
}

/** A phone's signed approval of a desktop: Ed25519 over `pb/link/v1|userId|desktopSignPub|expires`. */
export class SignedProofDto {
  /** UTC time in the form the API sends, for example 2026-12-14T08:12:00.000Z. */
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, {
    message: StringUtil.get('EXPIRES_FORMAT'),
  })
  expires: string;

  @IsString()
  @Matches(SIGNATURE)
  sig: string;
}

export class RegisterDeviceDto {
  @IsIn(['PHONE', 'DESKTOP'])
  kind: 'PHONE' | 'DESKTOP';

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @Length(1, 50)
  name: string;

  @ValidateNested()
  @Type(() => BundleDto)
  bundle: BundleDto;

  /** Required for a phone: the secret returned when the user was created. */
  @IsOptional()
  @IsString()
  @Length(20, 100)
  registrationToken?: string;

  /** Required for a desktop: approval signed by the user's phone. */
  @IsOptional()
  @ValidateNested()
  @Type(() => SignedProofDto)
  linkProof?: SignedProofDto;
}

export class RevokeDeviceDto extends SignedProofDto {}
