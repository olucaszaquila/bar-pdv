import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

const UM_MINUTO = 60_000;

@Module({
  imports: [
    ThrottlerModule.forRoot({
      errorMessage: 'Muitas tentativas de login. Aguarde um minuto e tente de novo.',
      throttlers: [
        // Folgado, porque os aparelhos do bar costumam sair pelo mesmo IP.
        { name: 'ip', ttl: UM_MINUTO, limit: 30 },
        {
          name: 'conta',
          ttl: UM_MINUTO,
          limit: 5,
          getTracker: (req) => `${req.ip}|${String(req.body?.email ?? '').trim().toLowerCase().slice(0, 254)}`,
        },
      ],
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService],
})
export class AuthModule {}
