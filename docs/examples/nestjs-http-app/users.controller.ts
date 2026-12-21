import { Body, Controller, Delete, Get, Param, Patch, Post } from "@nestjs/common";
import { UsersService } from "./users.service.js";
@Controller("users")
export class UsersController {
  constructor(private readonly service: UsersService) {}
  @Post() create(@Body() body: unknown) {
    return this.service.create(body);
  }
  @Post("rollback-check") createThenFail(@Body() body: unknown) {
    return this.service.createThenFail(body);
  }
  @Get(":id") get(@Param("id") id: string) {
    return this.service.get(id);
  }
  @Patch(":id") update(@Param("id") id: string, @Body() body: unknown) {
    return this.service.update(id, body);
  }
  @Delete(":id") remove(@Param("id") id: string) {
    return this.service.remove(id);
  }
}
