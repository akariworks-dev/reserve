# Resources and services

A resource is a bookable person, room or piece of equipment. A service specifies the duration and any additional resources every appointment needs. In the [clinic example](../packages/README.md#standalone-example), Anna supplies working hours and the room limits simultaneous visits.

## Capacity

Use `per-reservation` for one room per group and `per-guest` for seats. A workshop with quantity 12 and seven occupied seats can accept a group of five. Count overlapping units at the busiest instant. A cleanup buffer extends occupancy beyond the end shown to the customer.

## Full day

Use `full-day` for a calendar day. Bind a business time zone to the request. A local day can span 23 or 25 hours. For a fixed consultation use `fixed` with minutes. For `flexible` specify the end of each step.

## Multi-resource bookings

Use `requiredResources` for a pool that every booking consumes. Use `allOf` when every named person must be present and `anyOf` for alternatives. Plan dependent steps together so the second appointment can constrain the first.

Run [catalog validation](../packages/integration.md#check-the-catalog) before enabling writes. Use [versioned offerings](../packages/integration.md#define-an-offering-on-the-server) to enforce combinations on the server.
