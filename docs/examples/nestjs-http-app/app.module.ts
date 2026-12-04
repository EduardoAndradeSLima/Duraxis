import { Module } from "@nestjs/common";
import { DuraxisModule } from "@duraxis/nestjs";
import { config } from "./duraxis.config.js";
import { User } from "./user.js";
import { UsersController } from "./users.controller.js";
import { UsersService } from "./users.service.js";
@Module({
  imports: [DuraxisModule.forFeature([User])],
  providers: [UsersService],
  controllers: [UsersController],
})
class UsersModule {}
@Module({ imports: [DuraxisModule.forRoot(config), UsersModule] })
export class ApplicationModule {}
