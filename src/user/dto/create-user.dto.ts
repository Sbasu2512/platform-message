import { StringUtil } from '../../common/utils/string.util.js';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, Length, Matches } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateUserDto {
  @Transform(trim)
  @IsString()
  @Length(3, 30)
  @Matches(/^[a-zA-Z0-9._]+$/, {
    message: StringUtil.get('USERNAME_FORMAT'),
  })
  username: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @Length(1, 50)
  displayName: string;
}
