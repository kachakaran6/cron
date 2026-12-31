import dns from 'node:dns/promises';
import ipaddr from 'ipaddr.js';

export class SecuritySSRFException extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecuritySSRFException';
  }
}

/**
 * Validates a target URL against forbidden IP ranges, localhost, and cloud metadata
 */
export async function validateSafeUrl(rawUrl: string): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SecuritySSRFException('Invalid URL format');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SecuritySSRFException(`Forbidden protocol: ${parsed.protocol}. Only http: and https: are allowed.`);
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    throw new SecuritySSRFException(`SSRF Protection: Access to local hostname (${hostname}) is blocked.`);
  }

  // Resolve DNS to underlying IP addresses (or parse IP literal directly)
  const resolvedAddresses = ipaddr.isValid(hostname)
    ? [{ address: hostname }]
    : await dns.lookup(hostname, { all: true });

  if (!resolvedAddresses || resolvedAddresses.length === 0) {
    throw new SecuritySSRFException(`Could not resolve hostname: ${hostname}`);
  }

  const forbiddenRanges = new Set([
    'unspecified',
    'broadcast',
    'multicast',
    'linkLocal',
    'loopback',
    'private',
    'uniqueLocal',
    'reserved',
    'carrierGradeNat',
    'ipv4Mapped',
    'rfc6052',
    '6to4',
    'teredo',
  ]);

  for (const { address } of resolvedAddresses) {
    let addr = ipaddr.parse(address);
    if (addr.kind() === 'ipv6' && (addr as ipaddr.IPv6).isIPv4MappedAddress()) {
      addr = (addr as ipaddr.IPv6).toIPv4Address();
    }

    const range = addr.range();
    if (forbiddenRanges.has(range)) {
      throw new SecuritySSRFException(`SSRF Protection: Access to private/internal IP (${address}, ${range}) is blocked.`);
    }

    // Explicit check for AWS/GCP/Azure link-local cloud metadata
    if (address === '169.254.169.254' || address === 'fd00:ec2::254') {
      throw new SecuritySSRFException('SSRF Protection: Access to Cloud Metadata Service is prohibited.');
    }
  }

  return rawUrl;
}
