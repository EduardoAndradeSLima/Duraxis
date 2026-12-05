<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Data types

| Type    | Representation and constraints                                                |
| ------- | ----------------------------------------------------------------------------- |
| string  | Unicode text; inclusive code-point length limits                              |
| number  | Finite IEEE-754 value; optional min/max/integer validation                    |
| boolean | true or false                                                                 |
| date    | Date input or supported canonical date encoding; schema-aware comparison      |
| json    | Standard JSON scalars, arrays and objects; whole-column retrieval/replacement |

Primary keys support string, safe integer number and Date. JSON is not an index, primary/foreign key, sorting field, scalar comparison operand or relational projection/aggregate argument. JSON null/missing predicates remain available. Cycles, unsafe object keys and serialization hooks are rejected. Missing and explicit null differ in filtering and index membership; grouping normalizes both to null. See [validation](../orm/validation.md).
