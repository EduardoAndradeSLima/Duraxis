<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Pluggable storage

Core consumes versioned object reads, conditional mutations and listing through StorageDriver. It requires boundedReads capability. Memory, Disk and S3 implement this contract with different ownership and failure models. Keeping execution above storage allows the same query and ORM code to serve tests, local applications and compatible shared-object deployments. Review driver semantics before moving existing data; interchangeable APIs do not imply interchangeable physical formats.
