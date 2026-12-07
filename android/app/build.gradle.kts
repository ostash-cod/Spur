plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "de.ostash.spur"
    compileSdk = 35

    defaultConfig {
        applicationId = "de.ostash.spur"
        minSdk = 26
        targetSdk = 35
        versionCode = 63
        versionName = "0.10.24"
    }

    // Eigener Signaturschluessel (liegt NICHT im Repo). Pfad und Passwort kommen aus
    // Umgebungsvariablen SPUR_KEYSTORE und SPUR_KEYSTORE_PASSWORD (Alias: spur).
    // Ohne diese Variablen wird mit dem normalen Debug-Schluessel gebaut (nur zum Testen,
    // solche APKs duerfen NICHT veroeffentlicht werden).
    val spurKeystore = System.getenv("SPUR_KEYSTORE")
    if (spurKeystore != null) {
        signingConfigs {
            create("spur") {
                storeFile = file(spurKeystore)
                storePassword = System.getenv("SPUR_KEYSTORE_PASSWORD")
                keyAlias = "spur"
                keyPassword = System.getenv("SPUR_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        debug {
            if (spurKeystore != null) signingConfig = signingConfigs.getByName("spur")
            // Zum Testen ohne https; die fertige Version nutzt nur https.
            manifestPlaceholders["usesCleartext"] = "true"
        }
        release {
            if (spurKeystore != null) signingConfig = signingConfigs.getByName("spur")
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
    implementation("androidx.work:work-runtime-ktx:2.10.1")
    implementation("com.google.android.gms:play-services-location:21.3.0")
    implementation("com.google.android.gms:play-services-mlkit-document-scanner:16.0.0")
    testImplementation("junit:junit:4.13.2")
}
