# Fleet registration lookup

Fleet → Add vehicle and Fleet → Open vehicle use the same authenticated DVLA lookup. Enter a registration and leave the field, or press **Lookup DVLA**. Available values are placed in the unsaved form; only the existing Save/Add action changes the fleet vehicle. A failed lookup leaves the form unchanged. Missing values do not erase existing details.

## Server setup

Set these on the backend only, never with a `NEXT_PUBLIC_` prefix:

- `DVLA_API_KEY`: issued live Vehicle Enquiry Service key.
- `DVLA_TEST_API_KEY`: issued test key.
- `DVLA_ENVIRONMENT`: `live` (default) or `test` for an explicitly configured test backend.

Production uses the live key. The test key is used only against DVLA's UAT endpoint. There is no fallback from failed live lookups to mock data. Test responses are visibly labelled in the form.

No database migration is needed. Supplier responses are saved in the existing private `DriverOfficeRecord` table under environment-specific `DVLA_LOOKUP` keys. Fresh responses are reused for 15 minutes; concurrent identical requests share one upstream call. New upstream calls are spaced by at least 550 milliseconds on each backend process. Additional replicas would need a shared rate limiter; DVLA's 429 response is handled without retries.

## Fields and precision

The lookup fills supplied make, colour, fuel, engine capacity (cc), CO₂ (g/km), Euro status, MOT expiry and tax due dates. Zero emissions are retained. Unknown fuel/Euro values remain visible rather than disappearing from the form's dropdowns.

DVLA supplies first-registration **month**, not an exact day. This is retained in the supplier record and automatically fills the Date of First Registration field as a month/year when no exact date is already saved. Reopening the registration restores that month from the saved supplier record. An existing exact date is preserved. **Enter exact date from vehicle documents** switches to an optional day/month/year entry; no day is fabricated.

VES does not provide model, SWB/LWB category, current mileage, GPS device ID, insurance or dimensions. Those fields stay manual. Revenue weight is not assumed to be a verified plated or axle weight. Tax/MOT status is shown as supplier information and does not override maintenance, defects, assignment or fleet operational status.

## Verification

`node release-tests/dvla-lookup.cjs` uses mocked DVLA and storage responses. It verifies normalisation, field precision, live/test isolation, authentication, cache behaviour, safe errors and concurrent request sharing. Real key checks should use DVLA's documented test registrations against UAT, and a known fleet registration against live; never save a test response as a real fleet vehicle.

Official guide: https://developer-portal.driver-vehicle-licensing.api.gov.uk/apis/vehicle-enquiry-service/vehicle-enquiry-service-description.html
