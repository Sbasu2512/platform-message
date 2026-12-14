import { IsString, Length } from 'class-validator';

/** What the SMS forwarder on the verification phone posts for each incoming SMS. */
export class InboundSmsDto {
  /** The sender's number, as the phone shows it. */
  @IsString()
  @Length(5, 32)
  from: string;

  @IsString()
  @Length(1, 1000)
  body: string;
}
