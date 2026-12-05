<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Distributed ownership

Core stores immutable lock/lease tables referenced by the authoritative Control Head. A physical transaction owns a lease and fencing priority. Publication validates ownership and preserves control roots against the final expected CAS version. Data publication and terminal revocation share that CAS. Lease expiry alone never grants ownership; explicit recoveryClockSkewMs is an operator clock-skew assumption used by conditional revocation/grant. All writers must participate in the protocol. The [full coordination specification](distributed-specification.md) documents renewal, absence, lazy snapshots, preparation reuse and recovery races.

## Operating cooperating writers

Point all cooperating instances at the same storage namespace and ensure the storage driver supports the conditional operations required by Core. Do not bypass the protocol with direct writes to database objects. For Memory this coordination is local to the driver instance; Disk requires its documented exclusive ownership; S3 deployments require correctly configured shared storage and IAM.

On a lost or expired owner, acquisition is subject to the configured recovery and clock-skew assumptions, rather than a client simply deciding a lease has expired. Treat lock unavailability and ownership loss as failed work, and handle uncertain publication separately. See [distributed concurrency architecture](../architecture/distributed-locks.md) and the [full specification](distributed-specification.md) for fencing, renewal and recovery races.
