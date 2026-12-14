# Time zones

Choose the business IANA zone on the server. Search by local dates and send the returned ISO instants back unchanged. Render those instants with the viewer's time zone and offset.

## Repeated local times

In Europe/Warsaw on 31 October 2027, both 00:15 UTC and 01:15 UTC display as 02:15. Use the instant as the selection value and show the offset in the label. During a spring transition skip missing times. Test both edges in each supported zone.
