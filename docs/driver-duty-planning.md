# Driver duty planning and supplied forms

Implemented scope: standard, single-driver goods work in England, Scotland and Wales. No price, customer invoice, existing payroll/HMRC, navigation or POD evidence flow is replaced.

## Office flow

1. Confirm the booking using the existing admin/customer process.
2. Drivers → Bookings to allocate business + trade / Shifts to allocate commercial → Assign to driver.
3. Candidates have passed existing active/on-shift, licence/category and timed vehicle checks. Their label states whether an hours review exists; this is not final statutory eligibility.
4. Select Preview route + hours. A manager must save a reviewed hours/history snapshot for the driver/duty date. Dispatchers cannot self-approve missing history.
5. Confirm duty start, originating address, return-to-base requirement, vehicle/trailer plated weights, dimensions, heaviest axle weight and axle count, stop service times, and the standard GB operation declarations. Every confirmed stop is preserved in booked order. Open commercial shifts require real stop addresses.
6. Calculate. The planner combines assigned jobs and the proposed booking, including deadhead travel, preparation, service, waiting, paperwork and return travel. Default journey-time contingency is 15%, separately configurable.
7. Resolve all blocked issues. Confirm a safe **on-route** stopping place for every proposed break; a detour requires a revised route. Preview does not manufacture a legal parking place or availability at a service area.
8. Confirm assignment. A server-side fingerprint rechecks bookings, vehicle, reviewed history, activity and other plans. The preview expires after 15 minutes (30 seconds for live replanning). An assignment cannot bypass the preview using a direct API request. Existing duty booking/vehicle holds are checked/updated in the same transaction; an actual conflict rolls back the assignment and sheet.
9. A dated DUTY_PLAN is saved, with append-only versions, and the existing driver assignment/acceptance notification flow continues.

Admin sheet home: Drivers → Route / time + checksheets print → Automatic driver duty / route sheets. Select driver/date. In-progress and completed booking rows have View route sheet links. Previous manual sheet functionality remains available underneath.

Updated duties can be recalculated and confirmed from this same sheet screen. Started duties require a complete actual shift timeline, plus a current stop arrival or recent recorded driver location. Actual work is included before remaining stops are planned; unknown location or incomplete activity is blocked. A confirmation allowance is included for live previews. Replanning must not pretend an unrecorded break was taken. Drivers receive a portal notification when dispatch confirms an updated sheet.

## Driver flow

Your work → clock in → Your vehicle → pre-use check and signature → Your work → sign timesheet start → accept/start assigned work.

Every vehicle, including all five van categories, 7.5T, rigid and articulated vehicles, requires a signed version-3 pre-use check for that shift/possession. A different vehicle requires its own check. Start job, travel-to-stop and the explicit Driving activity action enforce the check on the server. Unsafe defects retain the existing Fleet hold. Version-1/2 checks remain readable but do not satisfy the new driving gate.

Your work → Today's route sheet + timesheet shows stops, planned times, breaks, totals and downloads. Drivers record actual Driving, Loading / other work, Break and POA; do this only when safely stopped. POA is never automatically counted as a break. Route-sheet mileage, trailer and fuel/AdBlue readings are saved separately from Fleet odometer updates.

After completing the existing POD and job process, return the vehicle where required, clock out, review actual time and sign the finished timesheet. A separate start and finish signature is retained with authenticated driver identity and server timestamps. A closed shift cannot acquire a backdated start signature. Amended source shifts require fresh office review; signatures are not silently rewritten.

Previous sheets: Your account → Timesheets. Choose date; the PDF contains the week ending Sunday.

Office time sheets: Drivers → Employee timesheets + payslips → Signed daily time sheets. Review/approve basic, time-and-half and double-time minutes against agreed pay terms. No unknown overtime terms are invented. The 18:00–06:00 column measures the supplied form's time band; it is **not** the legal goods-vehicle night-work window and is not automatically an allowance payment. Existing pay policy, payslip and invoice workflows remain separate.

## Forms

- Driver route form: logo, route/duty, driver, vehicle/trailer, planned start/finish, customer/account and booking references, stop addresses/postcodes, planned/actual arrival and departure, odometers, fuel/AdBlue readings and totals. Actual stop times come from recorded stop events.
- Daily time sheet: driver, week ending, agency, date, reg/trailer/route, planned/actual start/finish, start/end signatures, reviewed pay bands, 18–06 minutes and comments. Actual totals derive from attendance activities, not planned route estimates. Unknown pay bands are marked for review.
- Pre-use summary: all 18 general and four tail-lift items in the supplied van sheet, vehicle-specific N/A controls, defect reference, declaration and signature. HGV records add air/brake/tachograph checks and articulated coupling/trailer items. A Fleet vehicle's Inspections section links back to the signed sheet.

## Hours rules and conservative boundaries

The manager snapshot must be supported by tachograph/attendance and external-employment records: prior daily rest; last weekly rest and latest next weekly-rest start; weekly/previous-week driving; weekly work; valid 17/26-week reference-period figures including leave adjustments; available average-hours budget; extension and daily-rest-reduction usage; applicable agreement references. Missing data never means zero work.

Recorded prior work and declared external work intervals are checked for rolling 24-hour night-work limits. External work in the preceding 24 hours can be entered as ISO startsAt/endsAt interval JSON in the manager review. A complete snapshot is required even if the operation normally stays below the limits. New future duty plans consume remaining allowances and daily-rest gaps are checked against adjoining plans.

Supported automatic checks:

- Assimilated: 270-minute accumulated driving break clock; at least 45-minute inserted breaks; recorded split breaks count only in the correct 15-then-30 order. Loading/other work does not reset the driving clock.
- 540-minute normal daily driving; explicit 600-minute extension if fewer than two used/planned that fixed week.
- 3,360-minute fixed-week driving / 5,400-minute two-fixed-week driving; 3,600-minute maximum working week; 48-hour adjusted reference-period budget.
- 660-minute regular daily rest, or explicitly selected eligible 540-minute reduced daily rest with fewer than three reductions used/planned between weekly rests. Reduction counts and preceding rest are manager verified. No compensation is invented for daily rest reductions.
- Weekly-rest deadline cannot exceed six elapsed 24-hour periods after the reviewed previous weekly rest ended. Regular/reduced weekly rest and compensation must be reviewed by the manager; the planner does not independently certify historic weekly-rest patterns or accommodation.
- Working-time interruptions at six hours; 30 minutes total for work over six through nine hours / 45 over nine; inserted full 45-minute breaks meet both clocks. Actual infringements are flagged rather than repaired retrospectively.
- Goods night work 00:00–04:00: ten hours total working time in any relevant 24-hour window unless a referenced workforce/collective agreement specifies an applicable higher limit. This is separate from driving and pay bands.
- GB domestic: ten-hour driving / eleven-hour duty excluding breaks. The planner applies a conservative company 270/45 driving-break policy, six-hour working-break policy and eleven-hour daily-rest allowance; these must not be described as statutory GB domestic break/rest intervals. Domestic 48-hour opt-outs need an agreement reference and do not remove fatigue/rest duties.
- Mixed: conservative assimilated driving/rest/working-time checks plus domestic duty ceiling. Domestic driving is counted conservatively toward the driving allowance as well as working time.

NI, specialist exemptions, split daily rest, multi-manning and ferry/train concessions are not automatically approved. Fixed-week boundary duties require separate budget review. Alternative-fuel B-licence concessions and non-C+E trailer entitlements require specialist review. A zero-emission GB vehicle/combination up to 4.25T may use the domestic regime if confirmed; this is not inferred from its category name.

The snapshot/plan is an operational planning aid, not a statutory compliance certificate or a substitute for tachograph records or the operator's fatigue-management responsibility. No temporary emergency relaxation is applied automatically.

## Routing setup

Set HERE_ROUTING_API_KEY on the backend for truck/high-vehicle routing. Confirm plated weights and actual height/width/length, axle count and heaviest axle weight in the preview; Fleet weight mismatches block approval. Any restriction notice, missing route or unavailable provider blocks approval.

Without HERE, low vans can use existing Google estimates plus the configured contingency. HGV/high-vehicle plans are marked blocked rather than treating a car route as truck-safe. HERE costs/account setup are separate; no paid service has been purchased or configured by this change. Tachograph integration is not configured: driver activity and manager-reviewed imports/declarations remain the hours source.

No schema migration is needed: duty plans, history reviews, form readings and signatures use existing DriverOfficeRecord / DriverVehicleCheck storage. No live records are backfilled.

### Automatic route preparation

Opening an existing assignment's route sheet loads its driver, date and all booked stops; the old paper-entry form is collapsed separately. When dimensions/weight are available, the route preview calculates automatically, including before an hours review has been saved. Such a draft is clearly labelled and cannot be approved or used as the driver's approved duty until history, route scope and start location are confirmed. Missing vehicle measurements are requested once and can be remembered per vehicle; start/return locations and operating scope are remembered per driver through the explicit settings button. Actual activity totals prefill the hours review, but missing records are never treated as verified rest or zero external work. New assignments use the same automatic preparation and existing approval/break-location checks. Saving approval immediately refreshes the approved PDF on the sheets page. Open commercial shifts still require real destinations if the booking does not contain them. No migration or automatic production backfill is required.

## Sources checked 14 December 2026

- https://www.gov.uk/guidance/drivers-hours-goods-vehicles/1-assimilated-and-aetr-rules-on-drivers-hours
- https://www.gov.uk/guidance/drivers-hours-goods-vehicles/2-great-britain-domestic-rules-on-drivers-hours
- https://www.gov.uk/guidance/drivers-hours-goods-vehicles/3-mixed-assimilated-or-aetr-and-great-britain-domestic-driving
- https://www.gov.uk/guidance/drivers-hours-goods-vehicles/annex-2-working-time-rules
- https://www.gov.uk/drivers-hours/goods-vehicles
- https://www.legislation.gov.uk/uksi/2026/501/made
- https://docs.here.com/routing/docs/routing-v8-truck-routing

## Verification

Run node release-tests/driver-duty-planning.cjs from repository root. It uses isolated persistence, provider and authentication fixtures. Production database races and configured-provider accuracy require deployment acceptance checks; no real customer, email, SMS, payment or production DB calls are made by the tests.

Acceptance: manager review → van assignment preview → approved sheet in both portals → signed pre-use check → signed clock-in → actual activities → completed POD → clock-out/signature → office time-sheet review. Repeat for a second vehicle, unsafe defects, midnight, lost-response retry and conflicting assignments. HGV acceptance requires the routing key and verified driver documents.
