# List the recipes
default:
    @just --list

# Lint, format check, type check and tests (what CI runs)
check:
    deno task check

# Run the tests
test:
    deno task test

# Format every file
fmt:
    deno fmt
