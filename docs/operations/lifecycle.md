<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Connection lifecycle

createDatabase/createORM own factory-created drivers by default. Supplied driver instances are externally owned unless closeStorage is explicit. Close the runtime in finally, finish transaction streams before closure and await cleanup errors. Nest creates and drains registered connections through application hooks; enableShutdownHooks in bootstrap. Reusing a driver across independent application instances requires a compatible driver ownership model; two Disk opens cannot own the same directory.
