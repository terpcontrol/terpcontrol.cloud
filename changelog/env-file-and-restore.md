---
area: app
type: changed
action: On your own server: if a database password in .env holds spaces, quotes or backslashes and the server cannot reach its database after the update, write the value into .env that the database was set up with.
---
For your own server: values with spaces, quotes or backslashes in `.env` are now read in full instead of being cut, and
a restore works with any database password.
