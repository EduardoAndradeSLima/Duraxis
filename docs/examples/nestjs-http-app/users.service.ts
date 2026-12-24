import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { Repository } from "@duraxis/orm";
import { InjectDuraxisRepository, Transactional } from "@duraxis/nestjs";
import { User } from "./user.js";
function input(value: unknown): { id: string; email: string } {
  if (
    !value ||
    typeof value !== "object" ||
    !("id" in value) ||
    !("email" in value) ||
    typeof value.id !== "string" ||
    !value.id.trim() ||
    typeof value.email !== "string" ||
    !value.email.includes("@")
  )
    throw new BadRequestException("id and valid email are required");
  return { id: value.id, email: value.email };
}
@Injectable()
export class UsersService {
  constructor(@InjectDuraxisRepository(User) private readonly users: Repository<User>) {}
  @Transactional()
  async create(value: unknown) {
    return this.users.insert(input(value));
  }
  @Transactional()
  async createThenFail(value: unknown) {
    await this.users.insert(input(value));
    throw new Error("intentional rollback check");
  }
  async get(id: string) {
    const user = await this.users.findById(id);
    if (!user) throw new NotFoundException("User not found");
    return user;
  }
  @Transactional()
  async update(id: string, value: unknown) {
    const data = input(value);
    if (data.id !== id) throw new BadRequestException("Identity must match URL");
    await this.get(id);
    await this.users.update(id, { email: data.email });
    return this.get(id);
  }
  @Transactional()
  async remove(id: string) {
    await this.get(id);
    await this.users.delete(id);
    return { deleted: true };
  }
}
