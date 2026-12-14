# Reserve

Headless TypeScript booking engine for multi-step visits, shared resources and transactional checkout.

```sh
npm install @akariworks/reserve@1.2.0
```

[Quick start](./docs/getting-started.md) · [Guides](./docs/README.md) · [Packages](./packages/README.md) · [HTTP and SDK](./docs/rest-api.md) · [Changelog](./CHANGELOG.md)

Stable 1.2.0 includes automatic assignment. The [1.3.0-rc.5 preview](./packages/calendar/README.md) adds Google Calendar and Outlook. The [shared Payload adapter](./docs/payload.md) adds Payload 3 support in source. Existing plugin users should review the [migration guide](./docs/legacy.md).

## Development

Use Node 24.22.3 or later on the 24.x line. The private root delegates to the nine npm workspaces under packages, the isolated Payload 3 fixture and the [site](./website/README.md).

```sh
npm run setup
npm test
npm run demo:clinic
```

Use `npm run docs` for a local preview and `npm run check:docs` for website checks. See [release procedures](./packages/RELEASING.md).

## License

[MIT](./LICENSE). Built on [elghaied/payload-reserve](https://github.com/elghaied/payload-reserve). Earlier releases and pull requests are in the [original fork](https://github.com/wojtowicz-artur/payload-reserve).
