import { Controller, Get } from '@nestjs/common';

@Controller()
export class AppController {
  @Get('health')
  health() {
    return { status: 'ok', service: 'energyhub-api', timestamp: new Date().toISOString() };
  }

  @Get()
  root() {
    return {
      name: 'EnergyHub API',
      version: '0.1.0',
      docs: 'Veja o README do repositório para rotas e variáveis de ambiente.',
    };
  }
}
