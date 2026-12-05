<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Custom Storage Drivers

Implement StorageDriver from @duraxis/storage: get returns isolated bytes plus an opaque current version or null; put/delete obey explicit conditions; list returns deterministic live objects. Advertise boundedReads only when maxBytes is enforced safely. Preserve key identity, cancellation, version uniqueness across replacement/deletion/recreation and mutation uncertainty. Optional iteration, ownership verification, close and metrics have typed contracts. Run the internal conformance suite while developing in this repository and add independent-writer/fault-injection tests. Passing a few point operations does not establish distributed correctness. See [the storage contract](../architecture/storage-contract.md).
