import 'dotenv/config';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { origensPermitidas } from './common/cors';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { cors: { origin: origensPermitidas() } });
  app.use(helmet());
  const port = process.env.PORT ?? 3333;
  await app.listen(port);
  console.log(`API rodando em http://localhost:${port}`);
}
bootstrap();
