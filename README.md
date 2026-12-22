# Terp Control Software Stack - Forked from Plantalytix

See also:
- [Running on Raspberry PI](RASPBERRY-PI.md)
- [Upgrading an older firmware](UPGRADING-FIRMWARE.md)
- [TriAC-FIX (en)](TriAC-FIX.en.md) or [TriAC-FIX (de)](TriAC-FIX.de.md)

## License

Apache License 2.0, see [LICENSE](LICENSE). Commercial use, self-hosting and forks are welcome; "Terp Control"
is a registered trade mark and not part of the license (see [NOTICE](NOTICE)). Contributions are accepted under the same
license, no separate agreement needed.

## Getting started

### Prerequisites
- Docker
- Docker Compose
- Git
- A new firmware, that has the "Change server" option (see [Upgrading an older firmware](UPGRADING-FIRMWARE.md) if you don't have this)

### Quickstart
1. `cd myfolder`
1. `git clone https://github.com/terpcontrol/terpcontrol.cloud`
1. `cd terpcontrol.cloud/`
1. `cp .env.sample .env`
1. `vi .env` (or edit this file in any other way) 
1. `./up.sh`
1. Go to `http://<youripOrDomain>:8080` to access the web interface

### Firmware building
Before being able to connect the module to your server, you need to build a custom firmware. This firmware contains the 
server url specified in your .env file.
1. `cd myfolder/terpcontrol.cloud/`
1. `./build-fw.sh`
1. Now you can use the "Change server" option in the module to flash the firmware to your module. You'll need to input 
   the `API_URL_EXTERNAL` and the `SELF_REGISTRATION_PASSWORD` values from your `.env` file with the knob. With an
   empty `SELF_REGISTRATION_PASSWORD` the module does not ask for a password.
1. If the operation failed, it will display "connecting..." after pressing a button. This will not disappear until you 
   restart the module. 

### Upgrading / Restarting
1. `cd myfolder/terpcontrol.cloud/`
1. `./backup.sh` — an upgrade may migrate the database, which happens by itself on the next start.
1. `git pull` (optional: this gets you the latest changes from the repo)
1. `./migrate-check.sh` — asks whether the database can be migrated at all, and writes nothing. If it lists
   anything, that has to be cleaned up in the database first: the migration refuses to start on it, so the server
   would not come up.
1. `./up.sh` — if it stops and says the MongoDB data is not ready for the image, run `./upgrade-mongodb.sh` first.
   It takes a backup of its own before it changes anything. If it stops and names a database variable in `.env` that is
   read differently than before, write that line as the message says: the database keeps the value it was set up with.
1. `./build-fw.sh` (if you want to update the firmware as well)

## MQTT transport

The broker exposes two MQTT listeners:
- **1883 (plaintext)** — always available, kept for legacy firmware that cannot speak TLS.
- **8883 (MQTTS / TLS)** — enabled when a cert/key are supplied via config.

To enable MQTTS, run:

```sh
./scripts/setup-mqtts.sh
```

On the **first run** it reads `MQTT_HOST_EXTERNAL` from `.env`, generates a CA and a
server certificate signed by it, and writes `MQTTS_CERT_PEM_B64`, `MQTTS_KEY_PEM_B64`
(the server cert/key the broker serves on 8883) and `MQTTS_CA_PEM_B64` (the CA the
firmware trusts) into `.env`. The **CA private key** — the secret needed to rotate the
server cert later — is saved to `./mqtts-ca.key` (chmod 600, gitignored) and is
deliberately *not* stored in `.env`. Keep a backup of it somewhere safe; override the
path with `MQTTS_CA_KEY_FILE`.

Devices pin the **CA**, not the server cert. To **rotate** the server certificate, run
the script again: it detects the existing CA, reads the CA private key from
`./mqtts-ca.key` (or `$MQTTS_CA_KEY_FILE`, or `$MQTTS_CA_KEY_B64`), and issues a fresh
server cert signed by the same CA. Because the CA is unchanged, already-deployed devices
keep trusting the broker with no firmware update — just `./up.sh rabbitmq`
to serve the new cert. The key is read from a file rather than pasted because terminals
truncate a pasted line at 1024 bytes and the key is larger than that.

`build-fw.sh` reads the same `.env`: when `MQTTS_CA_PEM_B64` is present it bakes the CA
into the firmware build and points the device at the MQTTS port instead of the plaintext
one. OTAing this firmware switches the device's MQTT transport to TLS on its next
connect. If `MQTTS_CA_PEM_B64` is empty, the broker starts plaintext-only and the
firmware build keeps using the plaintext listener — existing deployments stay
backward-compatible by simply not configuring it.

## Management

### Admin tools
After running, you can access the management tools:
- http://localhost:8072 - RabbitMQ Management (guest, guest)
- http://localhost:8088 - Mongo Express (admin, pass)
- http://localhost:8086 - InfluxDB UI (*see `.env`*)

### Backup
1. `cd myfolder/terpcontrol.cloud/`
2. `./backup.sh`

This produces two files that are both needed, e.g.
```
backup-2025-10-29_22-12-27.influxdump
backup-2025-10-29_22-12-27.mongodump
```

Additionally, you may want to back up the `.env` file as well. With pictures in S3 (below) the bucket is not part
of the backup; back it up with your storage provider's tools.

### Pictures in S3
Pictures, timelapses and exports are stored in MongoDB unless an S3 bucket is configured (`S3_*` in `.env`, see
`.env.sample`). To switch an existing installation:
1. Set the `S3_*` variables in `.env`.
2. `./up.sh server` - new pictures go to the bucket; the old ones are still served from MongoDB.
3. `./move-media-to-s3.sh` - copies every picture into the bucket and removes it from MongoDB once the copy is
   checked. It can be run again after an interruption; `--dry-run` only counts, `--keep` copies without removing.

### Restore
1. `cd myfolder/terpcontrol.cloud/`
2. Place the backup files here
2. `./stop.sh server`
2. `./restore.sh backup-2025-10-29_22-12-27`
2. `./up.sh`
3. It may be necessary to create a new firmware version. Run `./build-fw.sh` if needed.

## Cleanup
To remove all data and start fresh:
1. `cd myfolder/terpcontrol.cloud/`
2. `./down.sh --volumes`
4. `cd ../`
5. `rm -rf terpcontrol.cloud/`
6. When starting fresh, you'll also need to use the module's "Change server" again, as this registers the module in the 
   server again.

## Development

The web app, the server and the shared types below run on the host and need Node.js 24.15 or newer, the first 24 the
web app's tests run on.

### Frontend

1. `cd webapp/`
2. `npm install`
3. `npm start` — serves on `http://localhost:4200` against the API in the root `.env`. To point it somewhere
   else, set `VITE_API_URL` in `webapp/.env.local` and delete its first line, which marks the file as generated.
   `npm run start:public` serves other machines too, under whatever name they reach it by; they then need to reach
   the API at `API_URL_EXTERNAL` as well.

And before committing:
1. `npm run lint:fix`
2. `npm run build`
3. `npm test`

### Backend

1. `cd server/`
2. `npm install`
3. Set all required environment variables (see the server's environment variables in `docker-compose.yaml`).
4. `npm start`

And before committing:
1. `npm run lint:fix`
2. `npm run build`

### Shared types

Every shape that crosses the wire is defined once, in `shared-types/src/v1/` — that is the `/v1` contract, and there
is no other. The types the webapp imports, the schemas the server validates with and the shapes the API document
describes itself with are all generated from it.

After changing a schema:
1. `cd shared-types/`
2. `npm install`
3. `npm run generate`, and commit what it writes (`v1.d.ts`, `openapi-schemas.json` and `v1-schemas/`)

The generated files are committed because both projects link this package with `file:` and no build of it runs for them.
CI regenerates and fails if the result differs.

### Firmware

Make sure that the following environment variables are set in `.env`:
```
API_URL_EXTERNAL=https://terpcontrol.cloud/api
MQTT_HOST_EXTERNAL=terpcontrol.cloud
MQTT_PORT_EXTERNAL=4883
```

(Adjust them as needed if you want to host the server yourself.)

Then try running `./provision-fw.sh fridge` to build a firmware for the fridge module and provision it via USB.

### Garmin viewer app

`garmin/` holds the Connect IQ widget that shows your grow on a Garmin watch or Edge computer. It is built in a
container, so no local Connect IQ SDK install is needed — only Docker.

Set the `GARMIN_*` variables in `.env` (see `.env.sample`), then run:

```sh
./build-garmin.sh
```

The packaged app lands in `garmin/bin/terp-control-viewer.iq`. Upload it manually in the
[Connect IQ developer dashboard](https://apps.garmin.com/developer/dashboard) — there is no automated store upload.

Two things are worth knowing:

- **The Garmin login is only for device definitions.** The compiler needs a definition file per device listed in
  `garmin/manifest.xml`, and Garmin serves those only to a signed-in developer account. They are cached in
  `~/.Garmin/ConnectIQ/Devices`, so only the first build talks to Garmin.
- **The developer key decides whether the build is publishable.** `GARMIN_DEVELOPER_KEY_B64` must stay the same across
  releases; the store rejects an update signed with a different key. Without it the build only succeeds when
  `GARMIN_ALLOW_EPHEMERAL_KEY=1` is set, and then only proves that the app still compiles.
