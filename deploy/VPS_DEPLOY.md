# Deploy on a 2 GB Ubuntu VPS

## 1. Add 2 GB of swap

Check `swapon --show`. On a fresh VPS without swap, run the following.

```sh
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
swapon --show
```

## 2. Install Docker and clone the repo

Install Docker Engine, Buildx, and the Compose plugin from [Docker's Ubuntu apt repository](https://docs.docker.com/engine/install/ubuntu/#install-using-the-apt-repository). Run the commands below from an account with Docker access.

```sh
docker compose version
git clone YOUR_REPOSITORY_URL website-change-tracker
cd website-change-tracker
```

If the deployment files are in a subdirectory, enter it before creating `.env`.

```sh
cp .env.example .env
chmod 600 .env
```

## 3. Configure .env and DNS

- Set `APP_ENV=production`. Generate separate values for `POSTGRES_PASSWORD` and `JWT_SECRET` with `openssl rand -hex 32`. Put the database password in `DATABASE_URL` too.
- Set the three `LLM_*` values using a preset in the [README](../README.md).
- Set `SITE_ADDRESS=tracker.example.com` to your bare hostname. Point its DNS to the VPS and allow inbound TCP 80 and 443 for automatic HTTPS. Use `SITE_ADDRESS=:80` for an HTTP smoke test by IP.
- Set `DEMO_ENABLED=true` only for a deployment where visitors may modify the shared demo pages.

## 4. Start and verify

```sh
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps
curl -fsS https://tracker.example.com/api/health
```

For an IP smoke test, use `http://<vps-ip>/api/health`. Expect `{"status":"ok","database":"ok"}`. The API applies migrations at startup and the worker starts after the API passes its health check.

## 5. Back up and inspect logs

```sh
umask 077
docker compose -f docker-compose.prod.yml exec -T db \
  pg_dump -U tracker -d tracker -Fc > "tracker-$(date +%F).dump"
docker compose -f docker-compose.prod.yml logs --tail=100 api worker proxy db
```

Copy database dumps off the VPS and keep a secure copy of `.env` for recovery.
