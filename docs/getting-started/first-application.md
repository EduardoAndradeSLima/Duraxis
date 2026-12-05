<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Build the first project workspace

Start from the executable [standalone example](standalone.md). Keep User identity separate from Project membership, store document metadata in Documents, and give Comments a `documentId` plus indexed `nodeId` for per-node counts. Tags can use a junction collection through ORM ManyToMany.

1. Define entity columns, relationship foreign keys and indexes before writing services.
2. Keep connection configuration in the generated `src/duraxis.config.ts`.
3. Initialize with schema creation only for an empty local example. Adopt reviewed migrations and runtime schema validation for deployment.
4. Put related database changes in one transaction. Return transport DTOs from services, not live repositories or transaction iterators.
5. Add comment counts through the [native aggregate builder](../queries/aggregations.md).
6. Test each service using a fresh Memory driver; exercise Disk reopen and S3 coordination separately.
7. Close returned ORM/database resources in finally and enable Nest shutdown hooks.

Continue with [document platform](../guides/document-platform.md), [relationships](../orm/relationships.md) and [migration workflow](../migrations/workflow.md).
