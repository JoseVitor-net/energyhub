import { Controller, Get } from '@nestjs/common';

@Controller()
export class AppController {
  @Get('health')
  health() {
    return { status: 'ok', service: 'energyhub-api', timestamp: new Date().toISOString() };
  }

  /**
   * LAN discovery fingerprint used by the Windows agent to find this server
   * automatically (avoids port guessing/conflicts). Unauthenticated by
   * design for home-LAN discovery; exposes only service identity.
   */
  @Get('discovery')
  discovery() {
    return {
      service: 'energyhub-api',
      name: 'EnergyHub API',
      version: '0.1.0',
      timestamp: new Date().toISOString(),
    };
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
