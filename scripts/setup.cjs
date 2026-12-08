const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");

const ENV_FILE = path.join(ROOT, ".env");
const ENV_EXAMPLE = path.join(ROOT, ".env.example");

// Required application directories
const DIRECTORIES = [
    "storage",
    "storage/pdfs",
    "storage/thumbnails",
    "data",
    "backups"
];

function generateSecret() {
    return crypto.randomBytes(48).toString("hex");
}

function generatePassword() {
    return crypto.randomBytes(24).toString("hex");
}

function readEnvValue(content, key) {
    const regex = new RegExp(
        `^${key}=(.*)$`,
        "m"
    );

    const match = content.match(regex);

    return match ? match[1].trim() : null;
}

function updateEnvValue(content, key, value) {
    const regex = new RegExp(
        `^${key}=.*$`,
        "m"
    );

    if (regex.test(content)) {
        return content.replace(regex, `${key}=${value}`);
    }

    return `${content.trimEnd()}\n${key}=${value}\n`;
}

function isPlaceholder(value) {
    return !value ||
        value.includes("REPLACE_WITH") ||
        value.includes("CHANGE_THIS") ||
        value.includes("YOUR_LONG");
}

function createDirectories() {
    console.log("\nCreating application directories...\n");

    for (const directory of DIRECTORIES) {
        const fullPath = path.join(ROOT, directory);

        fs.mkdirSync(fullPath, {
            recursive: true
        });

        console.log(`  [OK] ${directory}`);
    }
}

function createEnvironment() {
    console.log("\nPreparing environment configuration...\n");

    let content = "";

    if (fs.existsSync(ENV_FILE)) {
        content = fs.readFileSync(ENV_FILE, "utf8");
        console.log("  Existing .env found. Preserving configuration.");
    } else if (fs.existsSync(ENV_EXAMPLE)) {
        content = fs.readFileSync(ENV_EXAMPLE, "utf8");
        console.log("  Creating .env from .env.example.");
    } else {
        throw new Error(".env.example is missing.");
    }

    const defaults = {
        PORT: "3000",
        ADMIN_USERNAME: "admin",
        PDF_SIGNATURE_EXPIRY: "60",
        VITE_BASE_PATH: "/pusthora/",
        VITE_ALLOWED_HOSTS: "",
        APP_BASE_PATH: "/pusthora"
    };

    for (const [key, value] of Object.entries(defaults)) {
        if (readEnvValue(content, key) === null) {
            content = updateEnvValue(content, key, value);
        }
    }

    const generated = {};

    // Generate secure secrets when missing or placeholders.
    for (const key of [
        "SESSION_SECRET",
        "PDF_SIGNATURE_SECRET"
    ]) {
        const current = readEnvValue(content, key);

        if (isPlaceholder(current) || current.length < 32) {
            generated[key] = generateSecret();

            content = updateEnvValue(
                content,
                key,
                generated[key]
            );
        }
    }

    // Generate initial administrator password if necessary.
    const currentPassword = readEnvValue(
        content,
        "ADMIN_PASSWORD"
    );

    if (isPlaceholder(currentPassword)) {
        generated.ADMIN_PASSWORD = generatePassword();

        content = updateEnvValue(
            content,
            "ADMIN_PASSWORD",
            generated.ADMIN_PASSWORD
        );
    }

    fs.writeFileSync(ENV_FILE, content, {
        encoding: "utf8",
        mode: 0o600
    });

    console.log("  [OK] .env configured.");

    if (generated.ADMIN_PASSWORD) {
        const username =
            readEnvValue(content, "ADMIN_USERNAME") || "admin";

        console.log("\n==================================");
        console.log(" INITIAL ADMINISTRATOR CREDENTIALS");
        console.log("==================================");
        console.log(`Username: ${username}`);
        console.log(`Password: ${generated.ADMIN_PASSWORD}`);
        console.log("==================================");

        console.log(
            "\nIMPORTANT: Save this password securely."
        );
    } else {
        console.log("  Existing administrator password preserved.");
    }
}

function checkNodeVersion() {
    const [major, minor] = process.versions.node
        .split(".")
        .map(Number);

    if (major < 20 || (major === 20 && minor < 19)) {
        throw new Error(
            "Pusthora requires Node.js 20.19.0 or newer."
        );
    }

    console.log(`Node.js version: ${process.version} [OK]`);
}

function main() {
    console.log("\n==================================");
    console.log("       PUSTHORA SETUP");
    console.log("==================================");

    checkNodeVersion();

    createDirectories();

    createEnvironment();

    console.log("\n==================================");
    console.log("       SETUP COMPLETED");
    console.log("==================================");

    console.log("\nNext steps:");
    console.log("  npm install");
    console.log("  npm run build");
    console.log("  npm start");

    console.log("\nYour existing application data is preserved.\n");
}

try {
    main();
} catch (error) {
    console.error("\nSETUP FAILED:");
    console.error(error.message);

    process.exitCode = 1;
}
