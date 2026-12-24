plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "de.ostash.lotse"
    compileSdk = 35

    defaultConfig {
        applicationId = "de.ostash.lotse"
        minSdk = 26
        targetSdk = 35
        versionCode = 2
        versionName = "0.2.0"
    }

    // Eigener Signaturschluessel fuer Lotse (liegt NICHT im Repo). Pfad und Passwort kommen aus
    // den Umgebungsvariablen LOTSE_KEYSTORE und LOTSE_KEYSTORE_PASSWORD (Alias: lotse).
    // Ohne diese Variablen wird mit dem normalen Debug-Schluessel gebaut (nur zum Testen).
    val lotseKeystore = System.getenv("LOTSE_KEYSTORE")
    if (lotseKeystore != null) {
        signingConfigs {
            create("lotse") {
                storeFile = file(lotseKeystore)
                storePassword = System.getenv("LOTSE_KEYSTORE_PASSWORD")
                keyAlias = "lotse"
                keyPassword = System.getenv("LOTSE_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        debug {
            if (lotseKeystore != null) signingConfig = signingConfigs.getByName("lotse")
            manifestPlaceholders["usesCleartext"] = "true"
        }
        release {
            if (lotseKeystore != null) signingConfig = signingConfigs.getByName("lotse")
            isMinifyEnabled = false
            manifestPlaceholders["usesCleartext"] = "false"
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2025.05.01")
    implementation(composeBom)
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.core:core-ktx:1.16.0")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.9.0")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.0")
    testImplementation("junit:junit:4.13.2")
}
