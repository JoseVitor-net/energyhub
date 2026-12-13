import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { hash } from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CreateUserDto, UpdateUserDto } from './dto/user.dto.js';

const PUBLIC_FIELDS = {
  id: true,
  email: true,
  name: true,
  role: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  list() {
    return this.prisma.user.findMany({
      select: PUBLIC_FIELDS,
      orderBy: { createdAt: 'asc' },
    });
  }

  async create(dto: CreateUserDto) {
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) throw new ConflictException('E-mail já cadastrado.');

    return this.prisma.user.create({
      data: {
        email,
        name: dto.name?.trim() || null,
        passwordHash: await hash(dto.password, 10),
        role: dto.role,
      },
      select: PUBLIC_FIELDS,
    });
  }

  async update(id: string, dto: UpdateUserDto) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) throw new NotFoundException('Usuário não encontrado.');

    if (user.role === 'admin' && dto.role && dto.role !== 'admin') {
      await this.assertNotLastAdmin(id, 'Rebaixar');
    }

    return this.prisma.user.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() || null } : {}),
        ...(dto.role ? { role: dto.role } : {}),
        ...(dto.password
          ? { passwordHash: await hash(dto.password, 10) }
          : {}),
      },
      select: PUBLIC_FIELDS,
    });
  }

  async remove(id: string, requesterId: string) {
    if (id === requesterId) {
      throw new ForbiddenException('Você não pode excluir a própria conta.');
    }
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) throw new NotFoundException('Usuário não encontrado.');
    if (user.role === 'admin') {
      await this.assertNotLastAdmin(id, 'Excluir');
    }
    await this.prisma.user.delete({ where: { id } });
    return { deleted: true, id };
  }

  private async assertNotLastAdmin(id: string, action: string) {
    const admins = await this.prisma.user.count({ where: { role: 'admin' } });
    const target = await this.prisma.user.findUnique({ where: { id } });
    if (target?.role === 'admin' && admins <= 1) {
      throw new BadRequestException(
        `${action} o único administrador deixaria o painel sem acesso administrativo.`,
      );
    }
  }
}
