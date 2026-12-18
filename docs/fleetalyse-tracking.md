# Fleetalyse tracking setup

Implemented 17 December 2026. Hardware installation and live acceptance are still pending.

## Setup and flow

1. Set `FLEETALYSE_API_KEY` on the Railway backend. It is never sent to the frontend, logged, or placed in request URLs.
2. Grant the key access to the intended vehicles and `unit/list`. The current key also has `route/list` and `unit_data/ignitions`; these are available for future history views but this change reads latest positions only.
3. Deploy backend and frontend changes. Open Admin → Tracking. The account banner distinguishes connected, unconfigured and unavailable access. Connected means API access succeeded, not that a physical tracker is reporting.
4. The dashboard lists active fleet vehicles, with their current assigned booking/driver where available. Registrations are compared ignoring spaces and hyphens. An optional existing GPS device ID must also match the Fleetalyse unit ID or IMEI. Ambiguous or conflicting matches fail closed.
5. Trackers without a matching active fleet record appear separately, including the personal test car. No company vehicle is created and no booking/assignment is changed automatically.
6. Fit the SIM and power/install the tracker later using the supplier/manufacturer instructions. Once valid reports arrive, the map shows location, captured timestamp, speed in mph and direction. Reports older than two minutes are last known, not live; undated, invalid and zero placeholder coordinates do not create pins.
7. Starting a driver job enables tracker-based job tracking automatically. Owner-only customer tracking, public booking links, driver tracker status and delivery-progress/ETA views use the assigned vehicle's tracker. An eligible working activity and active assignment are required. Customer views hide pre-journey, previous-assignment, off-duty, completed and explicitly stopped locations.
8. Background collection starts with the backend, takes an initial reading after five seconds and polls every minute without any page being open. Valid reported points are stored in TrackerLocationSample with capture time, unit/registration and matching vehicle ID. Repeated timestamps are not saved twice; a database claim coordinates backend replicas. The staff map displays collector health and the last successful save.
9. Break/rest/POA hides customer location; returning to work restores eligible reads automatically. Hardware reporting and the staff fleet map do not depend on an open/logged-in driver browser session. Normal shift, job, proof, checks and signature workflows continue to apply.

## Phone tracking retired

The browser location watcher, phone-sharing buttons and their lifecycle hooks have been removed. Cached clients cannot continue uploading: the old start/location/stop endpoints return HTTP 410. Existing historical database records are retained, but current tracking readers do not use them. Contact phone numbers and navigation links are unchanged.

## Limits

- This is background server-side polling, not Fleetalyse data push. The backend must remain running (disable Railway app sleeping for continuous collection). It samples the latest reported point each minute; it does not guarantee a full-resolution journey or recover every movement during server/provider outages.
- The additive collection tables are installed with `node streamline-backend/scripts/setup-fleetalyse-collection.cjs`. They were prepared and verified for the current production database; the script is idempotent and never resets existing tables.
- Stored tracker samples are private and not exposed through customer APIs. Customer location requires their active job, current driver/vehicle assignment and eligible work activity; it is hidden as soon as final stops are completed or the driver reports completion.
- Journey and ignition history permissions do not themselves create history screens, driver identity, verified breaks or tachograph records.
- Tracker movement is not used to clock people in/out, approve pay, classify stationary time as rest or replace the existing driving-hours rules. No payroll or compliance calculations were changed.
- Hardware compatibility, live GPS, SIM connectivity, refresh intervals and actual vehicle data must be checked during the later car test. This work does not claim that test has happened.
- If Fleetalyse registration changes when the tracker moves, update the corresponding fleet registration/device ID and the API key's vehicle selection as needed.

## Verification

Backend/frontend production builds and isolated provider, privacy, rendering, driver status, attendance and delivery-progress checks. These use mock providers/data; no production database, live tracker, customer message or API credential is used by the tests.

Sources: [Fleetalyse API guide](https://fleetalyse.co.uk/gps-tracker-api), [API specification](https://login.fleetalyse.co.uk/api/).

## Driver stop timestamps

Existing ordered driver actions remain the only way to record en-route, arrival, collection and delivery completion. The driver portal and delivery progress show those times per stop; printed route sheets show the same button-event log. GPS never changes stop status. An arrived time may fill its matching paper route row; collection/delivery completion is labelled separately and never invented as a departure time. Signed paper departures remain office-entered. Reassignments cannot borrow timestamp records from a different driver/vehicle or before the current assignment.
