plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val repoRoot = rootDir.parentFile
val keystorePath: String? = System.getenv("SAFELIGHT_KEYSTORE")

android {
    namespace = "app.safelight"
    compileSdk = 36
    ndkVersion = "30.0.16248370"

    defaultConfig {
        applicationId = "app.safelight"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        ndk { abiFilters += listOf("arm64-v8a", "x86_64") }
        externalNativeBuild {
            cmake {
                arguments += listOf("-DANDROID_STL=c++_static", "-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON")
            }
        }
    }

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.31.6"
        }
    }

    signingConfigs {
        if (keystorePath != null) {
            create("release") {
                storeFile = file(keystorePath)
                storePassword = System.getenv("SAFELIGHT_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("SAFELIGHT_KEY_ALIAS")
                keyPassword = System.getenv("SAFELIGHT_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (keystorePath != null) signingConfig = signingConfigs.getByName("release")
        }
    }

    // The interface and the models are shared with the Windows app, so they are
    // taken from the repository folders instead of being copied into this one.
    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("shared-assets"))

    androidResources { noCompress += listOf("bin", "param") }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures { buildConfig = true }
    packaging { jniLibs { useLegacyPackaging = false } }
}

kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }

val sharedAssets by tasks.registering(Sync::class) {
    into(layout.buildDirectory.dir("shared-assets"))
    from(repoRoot.resolve("ui/dist")) { into("ui") }
    from(repoRoot.resolve("models")) { include("*.param", "*.bin"); into("models") }
    from(repoRoot.resolve("THIRD_PARTY_LICENSES.md")) { into("ui") }
    doFirst {
        check(repoRoot.resolve("ui/dist/index.html").exists()) { "Build the interface first: cd ui && npm ci && npm run build" }
        check(repoRoot.resolve("models/realesrgan-x4plus.bin").exists()) { "Fetch the models first: python3 scripts/fetch_components.py engine" }
    }
}
tasks.named("preBuild") { dependsOn(sharedAssets) }

dependencies {
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.activity:activity-ktx:1.12.4")
    implementation("androidx.webkit:webkit:1.15.0")
    implementation("androidx.exifinterface:exifinterface:1.4.2")
    implementation("androidx.camera:camera-core:1.5.3")
    implementation("androidx.camera:camera-camera2:1.5.3")
    implementation("androidx.camera:camera-lifecycle:1.5.3")
    implementation("androidx.camera:camera-view:1.5.3")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test:core-ktx:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
}
