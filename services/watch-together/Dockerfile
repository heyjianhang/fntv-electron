ARG GO_IMAGE=golang:1.26-alpine
FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS build
ARG TARGETOS
ARG TARGETARCH
ARG VERSION=dev
WORKDIR /src
COPY go.mod *.go ./
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w -X main.release=$VERSION" -o /watch-together .

FROM scratch
LABEL org.opencontainers.image.source="https://github.com/heyjianhang/fntv-electron"
COPY --from=build /watch-together /watch-together
USER 65532:65532
EXPOSE 8787
ENTRYPOINT ["/watch-together"]
CMD ["-listen", ":8787"]
