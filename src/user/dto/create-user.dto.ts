import { IsNotEmpty, IsString, Length, Matches } from 'class-validator';

export class CreateUserDto {
  @IsString()
  @Length(3, 30)
  @Matches(/^[a-zA-Z0-9._]+$/, {
    message: 'Username can only contain letters, numbers, periods and underscores.',
  })
  username: string;

  @IsString()
  @IsNotEmpty()
  @Length(1, 50)
  displayName: string;
}
