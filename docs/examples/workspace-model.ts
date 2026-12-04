import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinTable,
  ManyToMany,
  ManyToOne,
  OneToMany,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "@duraxis/orm";

@Entity("workspace_users")
export class User {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Column({ type: "string", required: true, unique: true }) email!: string;
  @Column({ type: "boolean", default: true }) active!: boolean;
  @OneToMany(() => Project, (project) => project.owner) projects?: Project[];
}
@Entity("workspace_projects")
export class Project {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Column({ type: "string", required: true }) ownerId!: string;
  @Column({ type: "string", required: true }) name!: string;
  @CreateDateColumn() createdAt!: Date;
  @ManyToOne(() => User, { foreignKey: "ownerId", onDelete: "RESTRICT" }) owner?: User;
  @OneToMany(() => Document, (document) => document.project) documents?: Document[];
}
@Entity("workspace_documents")
export class Document {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Column({ type: "string", required: true }) projectId!: string;
  @Column({ type: "string", required: true }) content!: string;
  @Column({ type: "json", default: {} }) metadata!: object;
  @UpdateDateColumn() updatedAt!: Date;
  @ManyToOne(() => Project, { foreignKey: "projectId", onDelete: "CASCADE" }) project?: Project;
  @OneToMany(() => Comment, (comment) => comment.document) comments?: Comment[];
  @JoinTable({
    name: "workspace_document_tags",
    joinColumn: "documentId",
    inverseJoinColumn: "tagId",
  })
  @ManyToMany(() => Tag, (tag) => tag.documents)
  tags?: Tag[];
}
@Index("document_node", [
  { property: "documentId", order: "ASC" },
  { property: "nodeId", order: "ASC" },
])
@Entity("workspace_comments")
export class Comment {
  @PrimaryGeneratedColumn("uuid") id!: string;
  @Column({ type: "string", required: true }) documentId!: string;
  @Column({ type: "string", required: true }) nodeId!: string;
  @Column({ type: "string", required: true }) body!: string;
  @Column({ type: "number", default: 0 }) score!: number;
  @ManyToOne(() => Document, { foreignKey: "documentId", onDelete: "CASCADE" }) document?: Document;
}
@Entity("workspace_tags")
export class Tag {
  @PrimaryColumn({ type: "string" }) id!: string;
  @Column({ type: "string", required: true }) label!: string;
  @ManyToMany(() => Document, (document) => document.tags) documents?: Document[];
}
