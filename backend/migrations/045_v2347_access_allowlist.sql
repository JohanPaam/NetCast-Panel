-- v2.4.7 : liste d'autorisation (IP / réseau / ASN) qui contourne le blocage ISP / VPN / datacenter
CREATE TABLE IF NOT EXISTS access_allowlist (
  id          SERIAL PRIMARY KEY,
  value       VARCHAR(255) NOT NULL,     -- IP, CIDR (1.2.3.0/24) ou ASxxxx
  label       VARCHAR(255),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
