import { Column, Entity, PrimaryColumn } from "@duraxis/orm";
@Entity("http_users")
export class User {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Column({ type: "string", required: true }) email!: string;
}
