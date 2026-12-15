export type GoogleCoordinates = [number, number]; // Longitude, latitude.

export class GoogleMapsError extends Error {
  constructor(message: string, public readonly status: number = 502) {
    super(message);
    this.name = "GoogleMapsError";
  }
}

function apiKey(): string {
  const key = process.env.GOOGLE_MAPS_API_KEY?.trim();
  if (!key) throw new GoogleMapsError("Route calculation is unavailable. Please contact us for a quote.", 503);
  return key;
}

async function request(url: string | URL, init: RequestInit = {}): Promise<any> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal, redirect: "error" });
    if (!response.ok) throw new Error("Google request failed");
    return await response.json();
  } catch {
    // Do not return upstream errors or URLs that could include the private key.
    throw new GoogleMapsError("Route calculation is unavailable. Please try again or contact us.");
  } finally {
    clearTimeout(timeout);
  }
}

function validCoordinates(value: GoogleCoordinates): boolean {
  return Array.isArray(value) && value.length === 2 &&
    Number.isFinite(value[0]) && Number.isFinite(value[1]) &&
    Math.abs(value[0]) <= 180 && Math.abs(value[1]) <= 90;
}

async function geocodeAddressQuery(address: string, parentSite = false, businessSite = false): Promise<{
  coordinates: GoogleCoordinates;
  coordinateSource: "google-geocoding";
}> {
  if (!address.trim() || address.length > 1500) {
    throw new GoogleMapsError("Enter a valid collection or delivery address.", 400);
  }
  const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
  url.searchParams.set("address", address.trim());
  url.searchParams.set("components", "country:GB");
  url.searchParams.set("region", "gb");
  url.searchParams.set("key", apiKey());
  const data = await request(url);
  if (data?.status === "ZERO_RESULTS") {
    throw new GoogleMapsError("An address could not be located. Please check the full address and postcode.", 400);
  }
  if (data?.status !== "OK" || !Array.isArray(data.results)) {
    throw new GoogleMapsError("Address location is unavailable. Please try again or contact us.");
  }
  const compactPostcode = (value: string) => value.toUpperCase().replace(/\s+/g, "");
  const expectedPostcode = address.match(/\b(GIR\s?0AA|[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2})\b/i)?.[0];
  const result = data.results.find((item: any) => {
    if (!item || !Array.isArray(item.address_components)) return false;
    const components = item.address_components;
    const country = components.find((part: any) => part?.types?.includes("country"));
    const postcode = components.find((part: any) => part?.types?.includes("postal_code"));
    const postcodeMatches = !!expectedPostcode && typeof postcode?.long_name === "string" &&
      compactPostcode(postcode.long_name) === compactPostcode(expectedPostcode);
    if (country?.short_name !== "GB" || (expectedPostcode && !postcodeMatches)) return false;
    if (businessSite) {
      // Require an exact named business, not a nearby street or postcode result.
      if (!Array.isArray(item.types) || !item.types.some((type: string) =>
        ["establishment", "point_of_interest"].includes(type)) ||
        item.types.some((type: string) => ["postal_code", "route", "locality"].includes(type))) return false;
    }
    if (parentSite || businessSite) {
      // A parent site must be an exact match at the original postcode. Never
      // substitute an approximate postcode/street centre for a named premises.
      if (item.partial_match) return false;
      const precision = item.geometry?.location_type;
      const precise = ["ROOFTOP", "RANGE_INTERPOLATED"].includes(precision);
      const namedSite = precision === "GEOMETRIC_CENTER" && Array.isArray(item.types) &&
        item.types.some((type: string) => ["establishment", "point_of_interest"].includes(type)) &&
        !item.types.some((type: string) => ["postal_code", "route"].includes(type));
      if (!precise && !namedSite) return false;
    }
    // Google may partially match a flat, business name or county while still
    // locating the building. Accept that only with the exact postcode and a
    // building-level result; never silently price from a street/postcode centre.
    if (item.partial_match) {
      const buildingLevel = ["ROOFTOP", "RANGE_INTERPOLATED"].includes(item.geometry?.location_type);
      if (!postcodeMatches || !buildingLevel) return false;
    }
    return true;
  });
  const point = result?.geometry?.location;
  const coordinates: GoogleCoordinates = [point?.lng, point?.lat];
  if (!validCoordinates(coordinates)) {
    throw new GoogleMapsError("An address could not be matched. Please check the full address and postcode.", 400);
  }
  return { coordinates, coordinateSource: "google-geocoding" };
}

function parentPremisesAddress(address: string): string | null {
  const parts = address.split(",").map(part => part.trim()).filter(Boolean);
  // Remove only a separate subpremises line, never a street/building number.
  if (parts.length < 4 || !/^(?:kiosk|unit|shop|suite|flat|apartment|apt)\s+(?:[a-z]?\d+[a-z]?(?:[-/]\d+[a-z]?)?|[a-z])$/i.test(parts[0])) return null;
  const parent = parts.slice(1);
  if (!/[a-z]/i.test(parent[0]) || !/\b(GIR\s?0AA|[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2})\b/i.test(parent.join(", "))) return null;
  return parent.join(", ");
}

function businessPremisesAddress(address: string): string | null {
  const parts = address.split(",").map(part => part.trim()).filter(Boolean);
  if (parts.length < 4) return null;
  const name = parts[0];
  // Only a separate business name before a premises/street line is eligible.
  // Never reinterpret a numbered street or an unnamed unit as a business.
  const subpremises = /^(?:kiosk|unit|shop|suite|flat|apartment|apt)\b/i;
  const streetEnding = /\b(?:road|rd|street|st|lane|ln|avenue|ave|drive|close|crescent|way|square|sq|court|terrace|place|postcode)\.?$/i;
  if (!/[a-z]/i.test(name) || /^\d/.test(name) || subpremises.test(name) || streetEnding.test(name)) return null;
  if (!/^\d/.test(parts[1]) && !subpremises.test(parts[1]) && !streetEnding.test(parts[1])) return null;
  const postcode = address.match(/\b(GIR\s?0AA|[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2})\b/i)?.[0];
  return postcode ? `${name}, ${postcode.toUpperCase()}` : null;
}

export async function geocodeGoogleAddress(address: string, stopLabel?: string): Promise<{
  coordinates: GoogleCoordinates;
  coordinateSource: "google-geocoding";
  addressMatch: "full-address" | "parent-site" | "business-site";
  geocodedAddress: string;
}> {
  if (!address.trim() || address.length > 1500) throw new GoogleMapsError("Enter a valid collection or delivery address.", 400);
  try {
    return { ...await geocodeAddressQuery(address), addressMatch: "full-address", geocodedAddress: address };
  } catch (error) {
    if (!(error instanceof GoogleMapsError) || error.status !== 400) throw error;
    const business = businessPremisesAddress(address);
    if (business) {
      try {
        // The full delivery address stays on the quote/booking. Only the map
        // query changes, and the exact original postcode remains mandatory.
        return { ...await geocodeAddressQuery(business, false, true), addressMatch: "business-site", geocodedAddress: business };
      } catch (retryError) {
        if (!(retryError instanceof GoogleMapsError) || retryError.status !== 400) throw retryError;
      }
    }
    const parent = parentPremisesAddress(address);
    if (parent) {
      try {
        return { ...await geocodeAddressQuery(parent, true), addressMatch: "parent-site", geocodedAddress: parent };
      } catch (retryError) {
        if (!(retryError instanceof GoogleMapsError) || retryError.status !== 400) throw retryError;
      }
    }
    throw new GoogleMapsError(`${stopLabel || "Address"} could not be matched on the map: "${address}". Check this address or contact us for a quote.`, 400);
  }
}

export async function calculateGoogleRoute(coordinates: GoogleCoordinates[]): Promise<{
  coordinates: GoogleCoordinates[];
  distanceMeters: number;
  distanceMiles: number;
  durationSeconds: number;
  durationMinutes: number;
}> {
  const key = apiKey();
  if (coordinates.length < 2 || coordinates.length > 102 || !coordinates.every(validCoordinates)) {
    throw new GoogleMapsError("The route contains invalid stops.", 400);
  }
  let distanceMeters = 0;
  let durationSeconds = 0;
  // Each request supports 25 intermediate stops. Share the boundary stop
  // between batches so long multi-drop routes retain every ordered leg.
  for (let start = 0; start < coordinates.length - 1; start += 26) {
    const batch = coordinates.slice(start, start + 27);
    // Different address spellings can resolve to the exact same point. There is
    // no driving leg in that case; Google's zero route can omit distanceMeters.
    if (batch.every(([lng, lat]) => lng === batch[0][0] && lat === batch[0][1])) continue;
    const waypoint = ([longitude, latitude]: GoogleCoordinates) => ({ location: { latLng: { latitude, longitude } } });
    const data = await request("https://routes.googleapis.com/directions/v2:computeRoutes", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": key,
        "X-Goog-FieldMask": "routes.distanceMeters,routes.duration",
      },
      body: JSON.stringify({
        origin: waypoint(batch[0]),
        destination: waypoint(batch[batch.length - 1]),
        intermediates: batch.slice(1, -1).map(waypoint),
        travelMode: "DRIVE",
        routingPreference: "TRAFFIC_UNAWARE",
        computeAlternativeRoutes: false,
        languageCode: "en-GB",
        units: "IMPERIAL",
      }),
    });
    const route = data?.routes?.[0];
    const duration = typeof route?.duration === "string" && /^(\d+(?:\.\d+)?)s$/.test(route.duration)
      ? Number(route.duration.slice(0, -1)) : NaN;
    if (typeof route?.distanceMeters !== "number" || !Number.isFinite(route.distanceMeters) ||
      route.distanceMeters < 0 || !Number.isFinite(duration) || duration < 0) {
      throw new GoogleMapsError("No road route could be calculated. Please check the addresses or contact us.");
    }
    distanceMeters += route.distanceMeters;
    durationSeconds += duration;
  }
  return {
    coordinates,
    distanceMeters,
    distanceMiles: Number((distanceMeters / 1609.344).toFixed(1)),
    durationSeconds,
    durationMinutes: Math.round(durationSeconds / 60),
  };
}
